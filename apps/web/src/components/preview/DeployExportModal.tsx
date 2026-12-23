import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Container,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  GitBranch,
  Globe,
  Loader2,
  Lock,
  Rocket,
  Unlock,
  X,
} from 'lucide-react';
import type {
  BackendStack,
  ExportGitHubRepoResponse,
  FrontendStack,
  SharedArtifact,
} from '@snapbuild/shared';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { toast } from '../../stores/useToastStore';

interface DeployExportModalProps {
  open: boolean;
  onClose: () => void;
  sessionId: string;
  sessionTitle: string;
  versionId: string;
  versionNumber: number;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  allowPublicShares: boolean;
}

type ModalTab = 'zip' | 'github' | 'share';

function toSuggestedRepoName(title: string, versionNumber: number): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug ? `${slug}` : `snapbuild-app-v${versionNumber}`;
}

export function DeployExportModal({
  open,
  onClose,
  sessionId,
  sessionTitle,
  versionId,
  versionNumber,
  frontendStack,
  backendStack,
  allowPublicShares,
}: DeployExportModalProps) {
  const [tab, setTab] = useState<ModalTab>('github');
  const [exportingZip, setExportingZip] = useState(false);

  // GitHub 表单状态（Token 仅存组件局部内存，关闭弹窗自动释放）
  const [repoName, setRepoName] = useState(() => toSuggestedRepoName(sessionTitle, versionNumber));
  const [description, setDescription] = useState(
    () => `Built with SnapBuild (${frontendStack}${backendStack !== 'none' ? ` + ${backendStack}` : ''})`,
  );
  const [commitMessage, setCommitMessage] = useState(
    () => `feat: export ${sessionTitle || 'SnapBuild App'} (v${versionNumber})`,
  );
  const [isPrivate, setIsPrivate] = useState(true);
  const [githubToken, setGithubToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [pushingGithub, setPushingGithub] = useState(false);
  const [githubResult, setGithubResult] = useState<ExportGitHubRepoResponse | null>(null);

  // 公开分享快捷状态
  const [creatingShare, setCreatingShare] = useState(false);
  const [createdShare, setCreatedShare] = useState<SharedArtifact | null>(null);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setRepoName(toSuggestedRepoName(sessionTitle, versionNumber));
    setGithubResult(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, sessionTitle, versionNumber]);

  const dockerSnippet = useMemo(() => {
    if (backendStack !== 'none') {
      return `docker compose up --build`;
    }
    return `docker build -t ${repoName || 'snapbuild-app'} .\ndocker run -p 8080:80 ${repoName || 'snapbuild-app'}`;
  }, [backendStack, repoName]);

  const shareFullUrl = useMemo(() => {
    if (!createdShare) return '';
    if (typeof window === 'undefined') return `/s/${createdShare.slug}`;
    return `${window.location.origin}/s/${createdShare.slug}`;
  }, [createdShare]);

  if (!open) return null;

  const handleCopy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCmd(key);
      window.setTimeout(() => setCopiedCmd((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      toast.warning('复制失败，请手动选中复制');
    }
  };

  const handleDownloadZip = async () => {
    if (exportingZip) return;
    setExportingZip(true);
    try {
      await api.exportVersionZip(sessionId, versionId, `snapbuild-v${versionNumber}.zip`);
      toast.success(`已导出完整工程与 Docker 部署包（v${versionNumber}）`);
    } catch (err) {
      toast.error('导出 ZIP 失败', err instanceof Error ? err.message : undefined);
    } finally {
      setExportingZip(false);
    }
  };

  const handlePushGitHub = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pushingGithub) return;
    const cleanRepo = repoName.trim();
    const cleanToken = githubToken.trim();
    if (!cleanRepo) {
      toast.warning('请填写 GitHub 仓库名');
      return;
    }
    if (!cleanToken) {
      toast.warning('请输入具备 repo 权限的 GitHub Personal Access Token');
      return;
    }

    setPushingGithub(true);
    setGithubResult(null);
    try {
      const res = await api.exportVersionToGitHub(sessionId, versionId, {
        token: cleanToken,
        repoName: cleanRepo,
        description: description.trim() || undefined,
        isPrivate,
        commitMessage: commitMessage.trim() || undefined,
      });
      setGithubResult(res);
      setGithubToken('');
      toast.success(`已成功推送 ${res.filesCount} 个文件到 GitHub 仓库`);
    } catch (err) {
      toast.error('推送到 GitHub 失败', err instanceof Error ? err.message : undefined);
    } finally {
      setPushingGithub(false);
    }
  };

  const handleQuickShare = async () => {
    if (creatingShare) return;
    setCreatingShare(true);
    try {
      const res = await api.createShare(sessionId, versionId, {
        title: sessionTitle || `SnapBuild 作品 v${versionNumber}`,
      });
      setCreatedShare(res.share);
      toast.success('公开托管链接已生成（已注入 OpenGraph 分享卡片元信息）');
    } catch (err) {
      toast.error('创建公开链接失败', err instanceof Error ? err.message : undefined);
    } finally {
      setCreatingShare(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="发布与导出工程"
        className="flex w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl"
      >
        {/* 标题栏 */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Rocket className="h-4 w-4 text-[var(--accent-focus)]" />
            <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
              发布与导出（v{versionNumber}）
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 分栏导航 */}
        <div className="flex border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/40 px-4 pt-2">
          {(
            [
              { id: 'github', label: '推送到 GitHub', icon: GitBranch },
              { id: 'zip', label: 'ZIP 与 Docker 包', icon: Container },
              { id: 'share', label: '公开托管与 SEO', icon: Globe },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={cn(
                  'inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-[12px] font-medium transition-colors cursor-pointer',
                  active
                    ? 'border-[var(--accent-focus)] text-[var(--text-primary)]'
                    : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* 内容区 */}
        <div className="max-h-[72vh] overflow-y-auto p-5 text-[12.5px]">
          {tab === 'github' && (
            <div className="space-y-4">
              <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
                自动补齐完整 Vite 工程、内置 shadcn/ui 组件源码与 Docker/Compose 配置，通过 GitHub Git Data API 原子创建仓库并提交初始代码。推送后可直接在 Vercel、Cloudflare Pages 或 Railway 导入部署。
              </p>

              {githubResult ? (
                <div className="space-y-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="h-4 w-4" />
                    <span>仓库已创建并推送成功</span>
                  </div>
                  <div className="space-y-1.5 text-[12px] text-[var(--text-primary)]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[var(--text-muted)]">仓库地址</span>
                      <a
                        href={githubResult.repoUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-[var(--accent-focus)] hover:underline"
                      >
                        <span>{githubResult.fullName}</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[var(--text-muted)]">分支 / 提交</span>
                      <span className="font-mono text-[11.5px]">
                        {githubResult.branch} @ {githubResult.commitSha.slice(0, 7)}（
                        {githubResult.filesCount} 个文件）
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <a
                      href={githubResult.repoUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-3 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>打开 GitHub 仓库</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => setGithubResult(null)}
                      className="inline-flex h-8 items-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      推送到新仓库
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={(e) => void handlePushGitHub(e)} className="space-y-3.5">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="space-y-1 sm:col-span-2">
                      <label className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                        仓库名称
                      </label>
                      <input
                        type="text"
                        required
                        value={repoName}
                        onChange={(e) => setRepoName(e.target.value)}
                        placeholder="my-snapbuild-app"
                        className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 font-mono text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                        提交信息（可选）
                      </label>
                      <input
                        type="text"
                        value={commitMessage}
                        onChange={(e) => setCommitMessage(e.target.value)}
                        placeholder="feat: initial export"
                        className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                      仓库描述（可选）
                    </label>
                    <input
                      type="text"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <label className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                        GitHub Personal Access Token（需具备 repo 权限）
                      </label>
                      <span className="text-[10.5px] text-[var(--text-muted)]">
                        仅单次使用，绝不入库
                      </span>
                    </div>
                    <div className="relative">
                      <input
                        type={showToken ? 'text' : 'password'}
                        required
                        autoComplete="off"
                        value={githubToken}
                        onChange={(e) => setGithubToken(e.target.value)}
                        placeholder="ghp_... 或 github_pat_..."
                        className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-3 pr-9 font-mono text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowToken((v) => !v)}
                        aria-label={showToken ? '隐藏 Token' : '显示 Token'}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-3 py-2">
                    <div className="flex items-center gap-2 text-[12px]">
                      {isPrivate ? (
                        <Lock className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                      ) : (
                        <Unlock className="h-3.5 w-3.5 text-amber-500" />
                      )}
                      <span className="font-medium text-[var(--text-primary)]">
                        {isPrivate ? '私有仓库（Private）' : '公开仓库（Public）'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsPrivate((v) => !v)}
                      className="rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      切换为{isPrivate ? '公开' : '私有'}
                    </button>
                  </div>

                  <div className="flex justify-end pt-1">
                    <button
                      type="submit"
                      disabled={pushingGithub}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-4 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 cursor-pointer"
                    >
                      {pushingGithub ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <GitBranch className="h-3.5 w-3.5" />
                      )}
                      <span>{pushingGithub ? '正在创建仓库并推送…' : '创建仓库并推送代码'}</span>
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {tab === 'zip' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-4 space-y-2">
                <div className="font-medium text-[var(--text-primary)]">
                  自动物化的生产级工程清单
                </div>
                <ul className="list-disc space-y-1 pl-4 text-[12px] text-[var(--text-secondary)]">
                  <li>独立可运行的 Vite + Tailwind v4 脚手架与完整依赖表（含按需使用的扩展可视化库）</li>
                  <li>自动递归物化工程引用到的内置 <code className="font-mono">@/components/ui/*</code> 源码，零私有运行时锁死</li>
                  <li>
                    内置 <code className="font-mono">.dockerignore</code>、多阶段生产{' '}
                    <code className="font-mono">Dockerfile</code>
                    {backendStack !== 'none' && (
                      <>
                        {' '}
                        与前后端编排 <code className="font-mono">docker-compose.yml</code>
                      </>
                    )}
                  </li>
                </ul>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                    Docker 一键部署命令
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopy(dockerSnippet, 'docker')}
                    className="inline-flex items-center gap-1 text-[11px] text-[var(--accent-focus)] hover:underline cursor-pointer"
                  >
                    {copiedCmd === 'docker' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    <span>{copiedCmd === 'docker' ? '已复制' : '复制命令'}</span>
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 font-mono text-[11.5px] text-[var(--text-primary)]">
                  {dockerSnippet}
                </pre>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={exportingZip}
                  onClick={() => void handleDownloadZip()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-4 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 cursor-pointer"
                >
                  {exportingZip ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  <span>下载完整 ZIP 部署包</span>
                </button>
              </div>
            </div>
          )}

          {tab === 'share' && (
            <div className="space-y-4">
              <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
                SnapBuild 内置永久只读托管端点 <code className="font-mono">/s/:slug</code>，服务端自动向页面注入安全转义的 <code className="font-mono">&lt;title&gt;</code> 与 OpenGraph 社交卡片元信息，打开即可交互体验，支持访客一键复刻。
              </p>

              {!allowPublicShares ? (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[12px] text-amber-700 dark:text-amber-400">
                  当前站点管理员已关闭创建新的公开分享链接。
                </div>
              ) : createdShare ? (
                <div className="space-y-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="h-4 w-4" />
                    <span>公开托管链接已就绪</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={shareFullUrl}
                      className="h-8.5 flex-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 font-mono text-[11.5px] text-[var(--text-primary)]"
                    />
                    <button
                      type="button"
                      onClick={() => void handleCopy(shareFullUrl, 'share')}
                      className="inline-flex h-8.5 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      {copiedCmd === 'share' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      <span>复制</span>
                    </button>
                    <a
                      href={shareFullUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-8.5 items-center gap-1 rounded-lg bg-[var(--action-primary-bg)] px-3 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>访问</span>
                    </a>
                  </div>
                </div>
              ) : (
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={creatingShare}
                    onClick={() => void handleQuickShare()}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-4 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 cursor-pointer"
                  >
                    {creatingShare ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Globe className="h-3.5 w-3.5" />
                    )}
                    <span>生成公开托管与 SEO 链接</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
