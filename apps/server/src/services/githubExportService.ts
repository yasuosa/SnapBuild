import type {
  BackendStack,
  ExportGitHubRepoResponse,
  FrontendStack,
} from '@snapbuild/shared';
import { AppError } from '../utils/httpError.js';
import { augmentExportFilesWithScaffold, type ExportScaffoldFile } from './zipScaffold.js';

const GITHUB_REPO_NAME_RE = /^[a-zA-Z0-9._-]{1,100}$/;
const GITHUB_API_TIMEOUT_MS = 25_000;

export interface ExportToGitHubInput {
  token: string;
  repoName: string;
  description?: string;
  isPrivate?: boolean;
  commitMessage?: string;
  title?: string;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  entryFile: string;
  files: ExportScaffoldFile[];
  signal?: AbortSignal;
  /** 仅用于本地自动化测试指向 mock GitHub HTTP 服务 */
  testOverrides?: {
    apiBaseUrl?: string;
  };
}

async function githubFetchJson<T>(
  baseUrl: string,
  endpoint: string,
  token: string,
  init: { method: string; body?: unknown; signal?: AbortSignal },
): Promise<T> {
  const timeoutSignal = AbortSignal.timeout(GITHUB_API_TIMEOUT_MS);
  const combinedSignal = init.signal
    ? AbortSignal.any([init.signal, timeoutSignal])
    : timeoutSignal;

  const res = await fetch(`${baseUrl}${endpoint}`, {
    method: init.method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'SnapBuild-Exporter/2.0',
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    redirect: 'error',
    signal: combinedSignal,
  });

  const text = await res.text();
  if (!res.ok) {
    let detail = '';
    try {
      const parsed = JSON.parse(text) as { message?: string };
      detail = parsed.message ?? '';
    } catch {
      detail = text.slice(0, 160);
    }
    if (res.status === 401 || res.status === 403) {
      throw new AppError(
        401,
        'GITHUB_AUTH_FAILED',
        `GitHub Token 无效或缺少 repo 写权限（HTTP ${res.status}）${detail ? `：${detail}` : ''}`,
      );
    }
    if (res.status === 422 && detail.toLowerCase().includes('already exists')) {
      throw new AppError(
        409,
        'GITHUB_REPO_EXISTS',
        `同名 GitHub 仓库已存在，请更换仓库名称后重试`,
      );
    }
    throw new AppError(
      502,
      'GITHUB_API_ERROR',
      `GitHub API 调用失败（HTTP ${res.status}）${detail ? `：${detail}` : ''}`,
    );
  }

  return (text ? JSON.parse(text) : {}) as T;
}

/**
 * 将当前版本经 `augmentExportFilesWithScaffold` 补全（含 UI Kit 源码、Vite 与 Docker/Compose 脚手架）后，
 * 通过 GitHub Git Data API 原子创建仓库并提交全部文件。Token 仅在本次内存请求中使用，绝不落盘或记录日志。
 */
export async function exportVersionToGitHub(
  input: ExportToGitHubInput,
): Promise<ExportGitHubRepoResponse> {
  const token = input.token.trim();
  const repoName = input.repoName.trim();

  if (!token) {
    throw new AppError(400, 'MISSING_GITHUB_TOKEN', '请提供具备 repo 权限的 GitHub Personal Access Token');
  }
  if (!GITHUB_REPO_NAME_RE.test(repoName)) {
    throw new AppError(
      400,
      'INVALID_REPO_NAME',
      '仓库名仅支持字母、数字、点、横线与下划线（1~100 字符）',
    );
  }

  const baseUrl = (input.testOverrides?.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
  const scaffoldedFiles = augmentExportFilesWithScaffold({
    files: input.files,
    frontendStack: input.frontendStack,
    backendStack: input.backendStack,
    entryFile: input.entryFile,
    title: input.title ?? repoName,
  });

  // 1. 创建新仓库（auto_init=true 以初始化主分支 HEAD 方便直接执行 Git Data API 原子树提交）
  const createdRepo = await githubFetchJson<{
    full_name: string;
    html_url: string;
    default_branch?: string;
    owner?: { login?: string };
  }>(baseUrl, '/user/repos', token, {
    method: 'POST',
    body: {
      name: repoName,
      description: (input.description ?? `Exported from SnapBuild (${input.title ?? repoName})`).slice(0, 200),
      private: Boolean(input.isPrivate),
      auto_init: true,
    },
    signal: input.signal,
  });

  const fullName = createdRepo.full_name;
  const branch = createdRepo.default_branch || 'main';

  // 2. 获取初始化提交的 HEAD SHA 与 base tree SHA
  const refData = await githubFetchJson<{ object: { sha: string } }>(
    baseUrl,
    `/repos/${fullName}/git/ref/heads/${encodeURIComponent(branch)}`,
    token,
    { method: 'GET', signal: input.signal },
  );
  const parentCommitSha = refData.object.sha;

  const parentCommit = await githubFetchJson<{ tree: { sha: string } }>(
    baseUrl,
    `/repos/${fullName}/git/commits/${parentCommitSha}`,
    token,
    { method: 'GET', signal: input.signal },
  );

  // 3. 批量创建 Blob 并构造新 Git Tree（文本用 utf-8，二进制附件用 base64）
  const treeEntries: Array<{ path: string; mode: '100644'; type: 'blob'; sha: string }> = [];
  for (const file of scaffoldedFiles) {
    const isBuffer = Buffer.isBuffer(file.content);
    const blob = await githubFetchJson<{ sha: string }>(
      baseUrl,
      `/repos/${fullName}/git/blobs`,
      token,
      {
        method: 'POST',
        body: {
          content: isBuffer ? file.content.toString('base64') : file.content,
          encoding: isBuffer ? 'base64' : 'utf-8',
        },
        signal: input.signal,
      },
    );
    treeEntries.push({
      path: file.path.replace(/\\/g, '/').replace(/^\/+/, ''),
      mode: '100644',
      type: 'blob',
      sha: blob.sha,
    });
  }

  const newTree = await githubFetchJson<{ sha: string }>(
    baseUrl,
    `/repos/${fullName}/git/trees`,
    token,
    {
      method: 'POST',
      body: {
        base_tree: parentCommit.tree.sha,
        tree: treeEntries,
      },
      signal: input.signal,
    },
  );

  const commit = await githubFetchJson<{ sha: string }>(
    baseUrl,
    `/repos/${fullName}/git/commits`,
    token,
    {
      method: 'POST',
      body: {
        message: (input.commitMessage ?? `feat: export ${input.title ?? repoName} from SnapBuild`).slice(0, 200),
        tree: newTree.sha,
        parents: [parentCommitSha],
      },
      signal: input.signal,
    },
  );

  await githubFetchJson<unknown>(
    baseUrl,
    `/repos/${fullName}/git/refs/heads/${encodeURIComponent(branch)}`,
    token,
    {
      method: 'PATCH',
      body: { sha: commit.sha, force: false },
      signal: input.signal,
    },
  );

  return {
    ok: true,
    repoUrl: createdRepo.html_url,
    fullName,
    commitSha: commit.sha,
    branch,
    filesCount: treeEntries.length,
  };
}
