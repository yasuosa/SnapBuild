import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Globe,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type { MarketplaceRegistrySource } from '@snapbuild/shared';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatRelativeTime } from '../../lib/time';
import { toast } from '../../stores/useToastStore';

interface RemoteRegistriesModalProps {
  open: boolean;
  registries: MarketplaceRegistrySource[];
  onClose: () => void;
  onChanged: () => Promise<void>;
}

export function RemoteRegistriesModal({
  open,
  registries,
  onClose,
  onChanged,
}: RemoteRegistriesModalProps) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [adding, setAdding] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !adding) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [open, adding, onClose]);

  if (!open) return null;

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (adding) return;
    const cleanName = name.trim();
    const cleanUrl = url.trim();
    if (!cleanName || !cleanUrl) {
      toast.warning('请填写远程源名称与 JSON 清单 URL');
      return;
    }

    setAdding(true);
    try {
      const added = await api.addMarketplaceRegistry({ name: cleanName, url: cleanUrl });
      setName('');
      setUrl('');
      try {
        const synced = await api.syncMarketplaceRegistry(added.registry.id);
        toast.success(
          `已添加并同步远程源「${cleanName}」`,
          `成功拉取 ${synced.itemCount} 项市场插件清单`,
        );
      } catch (syncErr) {
        const syncMsg = syncErr instanceof Error ? syncErr.message : '首次同步失败，可稍后手动重试';
        toast.warning(`已添加远程源「${cleanName}」，但首次同步失败`, syncMsg);
      }
      await onChanged();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '添加远程市场源失败';
      toast.error('添加失败', msg);
    } finally {
      setAdding(false);
    }
  };

  const handleSync = async (reg: MarketplaceRegistrySource) => {
    if (syncingId) return;
    setSyncingId(reg.id);
    try {
      const res = await api.syncMarketplaceRegistry(reg.id);
      toast.success(`已同步「${reg.name}」`, `拉取到 ${res.itemCount} 项市场插件清单`);
      await onChanged();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '同步远程源失败';
      toast.error('同步失败', msg);
    } finally {
      setSyncingId(null);
    }
  };

  const handleDelete = async (reg: MarketplaceRegistrySource) => {
    if (deletingId) return;
    setDeletingId(reg.id);
    try {
      await api.deleteMarketplaceRegistry(reg.id);
      toast.success(`已移除远程源「${reg.name}」`);
      await onChanged();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '移除远程源失败';
      toast.error('移除失败', msg);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!adding) onClose();
      }}
    >
      <div
        className="flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Globe className="h-4 w-4 text-[var(--text-primary)]" />
            <div>
              <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
                远程插件源管理 (Registry)
              </h2>
              <p className="text-[11.5px] text-[var(--text-muted)]">
                订阅团队或社区维护的 JSON 市场清单，拉取最新模型、MCP、技能与模板配方
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* 添加新源表单 */}
          <form
            onSubmit={(e) => void handleAdd(e)}
            className="space-y-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5"
          >
            <div className="text-[12px] font-medium text-[var(--text-primary)]">
              添加远程 JSON Registry
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="源名称（如团队插件源）"
                className="h-8.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
              />
              <input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com/snapbuild-registry.json"
                className="h-8.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 font-mono text-[12px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none sm:col-span-2"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={adding || !name.trim() || !url.trim()}
                className="inline-flex h-7.5 items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-3 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 cursor-pointer"
              >
                {adding ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                <span>添加远程源</span>
              </button>
            </div>
          </form>

          {/* 已订阅列表 */}
          <div className="space-y-2">
            <div className="text-[12px] font-medium text-[var(--text-secondary)]">
              已配置远程源 ({registries.length})
            </div>
            {registries.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[var(--border-default)] px-4 py-8 text-center text-[12px] text-[var(--text-muted)]">
                暂未添加第三方远程源，当前展示 SnapBuild 官方内置插件目录。
              </div>
            ) : (
              <div className="space-y-2">
                {registries.map((reg) => {
                  const syncing = syncingId === reg.id;
                  const deleting = deletingId === reg.id;
                  return (
                    <div
                      key={reg.id}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 space-y-1.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                              {reg.name}
                            </span>
                            {reg.lastSyncedAt && (
                              <span className="shrink-0 text-[10.5px] text-[var(--text-muted)]">
                                更新于 {formatRelativeTime(reg.lastSyncedAt)}
                              </span>
                            )}
                          </div>
                          <div className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                            {reg.url}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            disabled={syncing || deleting}
                            onClick={() => void handleSync(reg)}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                          >
                            <RefreshCw className={cn('h-3 w-3', syncing && 'animate-spin')} />
                            <span>同步</span>
                          </button>
                          <button
                            type="button"
                            disabled={syncing || deleting}
                            onClick={() => void handleDelete(reg)}
                            title="移除远程源"
                            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--status-danger)]/40 hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] disabled:opacity-50 cursor-pointer"
                          >
                            {deleting ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Trash2 className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                      </div>

                      {reg.lastError && (
                        <div className="flex items-start gap-1.5 rounded bg-[var(--status-danger-soft)] px-2 py-1 text-[11px] text-[var(--status-danger)]">
                          <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
                          <span className="break-words">{reg.lastError}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
