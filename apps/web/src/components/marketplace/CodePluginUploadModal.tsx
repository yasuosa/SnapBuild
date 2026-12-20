import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Code2,
  FileUp,
  Loader2,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import type { InstalledPluginItem, PluginPermission } from '@snapbuild/shared';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { toast } from '../../stores/useToastStore';

interface CodePluginUploadModalProps {
  open: boolean;
  onClose: () => void;
  onUploaded: (plugin: InstalledPluginItem) => void;
}

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;

const PERMISSION_OPTIONS: Array<{
  id: PluginPermission;
  label: string;
  desc: string;
}> = [
  { id: 'network', label: 'network', desc: '允许在隔离进程内发起外部网络请求' },
  { id: 'env', label: 'env', desc: '允许读取插件专属配置与环境变量' },
  { id: 'workspace_read', label: 'workspace_read', desc: '允许只读当前虚拟工作区文件清单' },
];

const TOOL_STARTER_CODE = `/**
 * SnapBuild 第三方工具插件示例（运行在独立隔离 Node 子进程中）
 */
export default {
  kind: 'tool',
  tools: [
    {
      name: 'format_currency_table',
      description: '将金额数字格式化为中文财务千分位摘要',
      readOnly: true,
      parameters: {
        type: 'object',
        properties: {
          amount: { type: 'number', description: '金额数值' },
        },
        required: ['amount'],
      },
      async execute(args) {
        const num = Number(args?.amount ?? 0);
        const formatted = new Intl.NumberFormat('zh-CN', {
          style: 'currency',
          currency: 'CNY',
        }).format(Number.isFinite(num) ? num : 0);
        return {
          ok: true,
          summary: \`已格式化金额：\${formatted}\`,
          output: formatted,
        };
      },
    },
  ],
};
`;

const PROVIDER_STARTER_CODE = `/**
 * SnapBuild 自定义模型 Provider 代码插件示例（运行在独立隔离 Node 子进程中）
 * 需导出：{ meta, testConnection(config, signal?), streamGenerate(req) }
 */
export default {
  meta: {
    id: 'custom-provider-plugin',
    name: '自定义模型插件',
    description: '本地上传的自定义模型适配插件，支持连接检测与流式代码生成',
    isBuiltin: false,
    requiresApiKey: false,
    supportsStreaming: true,
    defaultModels: [{ id: 'custom-v1', label: 'Custom v1' }],
    configSchema: [
      {
        key: 'model',
        label: '模型标识',
        type: 'text',
        defaultValue: 'custom-v1',
        placeholder: 'custom-v1',
      },
    ],
  },

  async testConnection(config) {
    const start = Date.now();
    const model = String(config?.model || 'custom-v1');
    return {
      ok: true,
      message: \`自定义模型插件就绪（当前模型：\${model}）\`,
      latencyMs: Date.now() - start,
    };
  },

  async *streamGenerate(req) {
    const prompt = String(req?.context?.userPrompt || '示例页面');
    const safePrompt = prompt.replace(/[<>&"]/g, '');
    const entry =
      req?.context?.backendStack === 'none' ? 'src/App.tsx' : 'frontend/src/App.tsx';
    const text =
      \`已通过自定义模型插件生成最小可运行示例。\\n\` +
      \`<snap_artifact title="自定义模型生成页" summary="由自定义 Provider 插件生成" entry="\${entry}">\\n\` +
      \`<snap_file path="\${entry}" action="upsert">\\n\` +
      \`export default function App() {\\n\` +
      \`  return (\\n\` +
      \`    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex items-center justify-center p-8">\\n\` +
      \`      <div className="max-w-md rounded-xl border border-zinc-800 bg-zinc-900 p-6 space-y-2">\\n\` +
      \`        <h1 className="text-lg font-semibold">自定义 Provider 插件已生效</h1>\\n\` +
      \`        <p className="text-sm text-zinc-400">需求：\${safePrompt}</p>\\n\` +
      \`      </div>\\n\` +
      \`    </div>\\n\` +
      \`  );\\n\` +
      \`}\\n\` +
      \`</snap_file>\\n\` +
      \`</snap_artifact>\\n\`;
    yield { type: 'text_delta', text };
  },
};
`;

async function computeSha256Hex(text: string): Promise<string | undefined> {
  if (typeof window === 'undefined' || !window.crypto?.subtle) return undefined;
  try {
    const encoded = new TextEncoder().encode(text);
    const buf = await window.crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return undefined;
  }
}

export function CodePluginUploadModal({
  open,
  onClose,
  onUploaded,
}: CodePluginUploadModalProps) {
  const [id, setId] = useState('');
  const [kind, setKind] = useState<'tool' | 'provider'>('tool');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [version, setVersion] = useState('1.0.0');
  const [author, setAuthor] = useState('local');
  const [tagsText, setTagsText] = useState('');
  const [permissions, setPermissions] = useState<PluginPermission[]>([]);
  const [code, setCode] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [sha256Preview, setSha256Preview] = useState<string | undefined>(undefined);
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setConfirmed(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    if (!code.trim()) {
      setSha256Preview(undefined);
      return;
    }
    void computeSha256Hex(code).then((hex) => {
      if (!cancelled) setSha256Preview(hex);
    });
    return () => {
      cancelled = true;
    };
  }, [open, code]);

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const togglePermission = (perm: PluginPermission) => {
    setPermissions((prev) =>
      prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm],
    );
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const text = await file.text();
      setCode(text);
      setFileName(file.name);
      if (!id.trim()) {
        const slugGuess = file.name
          .replace(/\.(mjs|js|cjs)$/i, '')
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 48);
        if (slugGuess.length >= 2) setId(slugGuess);
      }
      if (!name.trim()) {
        setName(file.name.replace(/\.(mjs|js|cjs)$/i, ''));
      }
    } catch {
      toast.error('读取本地脚本文件失败');
    }
  };

  const handleFillStarter = () => {
    const template = kind === 'tool' ? TOOL_STARTER_CODE : PROVIDER_STARTER_CODE;
    setCode(template);
    setFileName(null);
    if (!id.trim()) setId(kind === 'tool' ? 'custom-tool-plugin' : 'custom-provider-plugin');
    if (!name.trim()) setName(kind === 'tool' ? '自定义工具插件' : '自定义模型插件');
    if (!description.trim()) {
      setDescription(
        kind === 'tool'
          ? '运行在隔离 Node 子进程中的本地自定义 Agent 工具插件'
          : '本地上传的自定义模型适配插件',
      );
    }
  };

  const handleSubmit = async () => {
    if (submitting) return;
    const cleanId = id.trim().toLowerCase();
    if (!PLUGIN_ID_RE.test(cleanId)) {
      toast.warning('插件 ID 需为 2~48 位小写字母、数字或连字符，且以字母或数字开头');
      return;
    }
    if (!name.trim()) {
      toast.warning('请填写插件名称');
      return;
    }
    if (!description.trim()) {
      toast.warning('请填写插件简介');
      return;
    }
    if (!code.trim()) {
      toast.warning('请选择 .mjs 文件或粘贴插件 ESM 代码');
      return;
    }
    if (!confirmed) {
      toast.warning('请先勾选代码执行安全授权确认');
      return;
    }

    setSubmitting(true);
    try {
      const tags = Array.from(
        new Set(
          tagsText
            .split(/[,，\n]/)
            .map((t) => t.trim())
            .filter(Boolean),
        ),
      ).slice(0, 10);

      const res = await api.uploadCodePlugin({
        id: cleanId,
        kind,
        name: name.trim(),
        description: description.trim(),
        version: version.trim() || '1.0.0',
        author: author.trim() || 'local',
        tags,
        permissions,
        code,
        ...(sha256Preview ? { sha256: sha256Preview } : {}),
        confirmCodeExecution: true,
      });

      const toolCount = res.plugin.runtimeTools?.length ?? 0;
      toast.success(
        `已安装代码插件「${res.plugin.manifest.name}」`,
        toolCount > 0 ? `成功发现 ${toolCount} 个运行时工具` : '插件已激活并持久化',
      );
      onUploaded(res.plugin);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '上传代码插件失败';
      toast.error('上传 JS 插件失败', msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".mjs,.js,text/javascript,application/javascript"
        className="hidden"
        onChange={(e) => void handleFileChange(e)}
      />

      <div
        className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏 */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Code2 className="h-4 w-4 text-[var(--text-primary)]" />
            <div>
              <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
                上传第三方 JS 代码插件 (.mjs)
              </h2>
              <p className="text-[11.5px] text-[var(--text-muted)]">
                代码经人工安全确认后保存至本地并在隔离独立 Node 子进程中运行
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 表单主体 */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="text-[12px] font-medium text-[var(--text-primary)]">
                插件 ID <span className="text-[var(--status-danger)]">*</span>
              </label>
              <input
                type="text"
                value={id}
                onChange={(e) => setId(e.target.value.toLowerCase())}
                placeholder="例如：my-data-helper"
                className="h-8.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[12px] font-medium text-[var(--text-primary)]">
                插件类型 <span className="text-[var(--status-danger)]">*</span>
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    { id: 'tool', label: '工具插件 (tool)' },
                    { id: 'provider', label: '模型插件 (provider)' },
                  ] as const
                ).map((item) => {
                  const active = kind === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setKind(item.id)}
                      className={cn(
                        'h-8.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors cursor-pointer',
                        active
                          ? 'border-[var(--text-primary)] bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-default)]',
                      )}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
            <div className="space-y-1.5 sm:col-span-2">
              <label className="text-[12px] font-medium text-[var(--text-primary)]">
                显示名称 <span className="text-[var(--status-danger)]">*</span>
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：财务数据生成助手"
                className="h-8.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[12px] font-medium text-[var(--text-primary)]">版本号</label>
              <input
                type="text"
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                placeholder="1.0.0"
                className="h-8.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] outline-none"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-[12px] font-medium text-[var(--text-primary)]">
              简介描述 <span className="text-[var(--status-danger)]">*</span>
            </label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="说明该插件提供的运行时工具或扩展能力"
              className="h-8.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="text-[12px] font-medium text-[var(--text-primary)]">作者</label>
              <input
                type="text"
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                placeholder="local"
                className="h-8.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] outline-none"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-[12px] font-medium text-[var(--text-primary)]">
                标签（逗号分隔）
              </label>
              <input
                type="text"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="例如：数据, Mock, 工具"
                className="h-8.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
              />
            </div>
          </div>

          {/* 权限声明 */}
          <div className="space-y-1.5">
            <label className="text-[12px] font-medium text-[var(--text-primary)]">
              运行权限声明（最小权限原则）
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {PERMISSION_OPTIONS.map((opt) => {
                const checked = permissions.includes(opt.id);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => togglePermission(opt.id)}
                    className={cn(
                      'flex flex-col gap-0.5 rounded-lg border p-2.5 text-left transition-colors cursor-pointer',
                      checked
                        ? 'border-[var(--text-primary)] bg-[var(--bg-subtle)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-default)]',
                    )}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-mono text-[11.5px] font-medium text-[var(--text-primary)]">
                        {opt.label}
                      </span>
                      <span
                        className={cn(
                          'flex h-3.5 w-3.5 items-center justify-center rounded border',
                          checked
                            ? 'border-[var(--action-primary-bg)] bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                            : 'border-[var(--border-strong)]',
                        )}
                      >
                        {checked && <Check className="h-2.5 w-2.5" />}
                      </span>
                    </div>
                    <span className="text-[10.5px] leading-snug text-[var(--text-muted)]">
                      {opt.desc}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 代码上传与粘贴编辑 */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-[12px] font-medium text-[var(--text-primary)]">
                插件 ESM 源码 (.mjs) <span className="text-[var(--status-danger)]">*</span>
              </label>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleFillStarter}
                  className="inline-flex h-6.5 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <Sparkles className="h-3 w-3" />
                  <span>填入示例模板</span>
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex h-6.5 items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <FileUp className="h-3 w-3" />
                  <span>{fileName ? `已选：${fileName}` : '选择本地 .mjs 文件'}</span>
                </button>
              </div>
            </div>

            <textarea
              rows={9}
              spellCheck={false}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="导出 default 对象，例如 export default { kind: 'tool', tools: [...] }"
              className="w-full resize-y rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] p-3 font-mono text-[11.5px] leading-[1.6] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
            />

            {sha256Preview && (
              <div className="flex items-center justify-between gap-2 text-[10.5px] text-[var(--text-muted)]">
                <span className="truncate font-mono">SHA-256: {sha256Preview}</span>
                <span className="shrink-0 font-mono tabular-nums">{code.length} 字符</span>
              </div>
            )}
          </div>

          {/* 显式安全确认区 */}
          <label className="flex items-start gap-2.5 rounded-lg border border-[var(--status-warning)]/45 bg-[var(--status-warning-soft)]/55 p-3 cursor-pointer">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--action-primary-bg)] cursor-pointer"
            />
            <div className="space-y-0.5 text-[12px]">
              <div className="flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                <ShieldAlert className="h-3.5 w-3.5 text-[var(--status-warning)]" />
                <span>确认授权执行自定义 JS 代码插件</span>
              </div>
              <p className="text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                我已审阅上述代码内容，理解其将在独立隔离 Node 子进程中加载并执行，且可随时在插件市场停用或卸载。
              </p>
            </div>
          </label>
        </div>

        {/* 底部操作栏 */}
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-5 py-3">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            disabled={submitting || !confirmed}
            onClick={() => void handleSubmit()}
            className="inline-flex items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-4 py-1.5 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>上传并加载插件</span>
          </button>
        </div>
      </div>
    </div>
  );
}
