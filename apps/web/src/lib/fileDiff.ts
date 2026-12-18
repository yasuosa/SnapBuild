export interface DiffLine {
  type: 'context' | 'add' | 'remove';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface FileDiffSummary {
  path: string;
  action: 'upsert' | 'delete';
  added: number;
  removed: number;
  isNew: boolean;
  completed?: boolean;
  isActive?: boolean;
}

export interface FileDiffDetail extends FileDiffSummary {
  lines: DiffLine[];
}

export interface FileBadgeInfo {
  tag: string;
  colorClass: string;
  fileName: string;
  dirPath: string;
}

function splitLines(text: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

export function splitFilePath(fullPath: string): { fileName: string; dirPath: string } {
  const clean = fullPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const idx = clean.lastIndexOf('/');
  if (idx === -1) {
    return { fileName: clean, dirPath: '' };
  }
  return {
    fileName: clean.slice(idx + 1),
    dirPath: clean.slice(0, idx),
  };
}

export function getFileBadgeInfo(fullPath: string): FileBadgeInfo {
  const { fileName, dirPath } = splitFilePath(fullPath);
  const lower = fileName.toLowerCase();

  if (lower.endsWith('.tsx')) {
    return { tag: 'TSX', colorClass: 'text-sky-400', fileName, dirPath };
  }
  if (lower.endsWith('.ts')) {
    return { tag: 'TS', colorClass: 'text-blue-400', fileName, dirPath };
  }
  if (lower.endsWith('.jsx')) {
    return { tag: 'JSX', colorClass: 'text-cyan-400', fileName, dirPath };
  }
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) {
    return { tag: 'JS', colorClass: 'text-amber-400', fileName, dirPath };
  }
  if (lower.endsWith('.vue')) {
    return { tag: 'VUE', colorClass: 'text-emerald-400', fileName, dirPath };
  }
  if (lower.endsWith('.html')) {
    return { tag: 'HTML', colorClass: 'text-orange-400', fileName, dirPath };
  }
  if (lower.endsWith('.css')) {
    return { tag: 'CSS', colorClass: 'text-violet-400', fileName, dirPath };
  }
  if (lower.endsWith('.py')) {
    return { tag: 'PY', colorClass: 'text-yellow-400', fileName, dirPath };
  }
  if (lower.endsWith('.go') || lower === 'go.mod') {
    return { tag: 'GO', colorClass: 'text-teal-400', fileName, dirPath };
  }
  if (lower.endsWith('.json')) {
    return { tag: 'JSON', colorClass: 'text-zinc-400', fileName, dirPath };
  }
  if (lower.endsWith('.md')) {
    return { tag: 'MD', colorClass: 'text-slate-400', fileName, dirPath };
  }
  return { tag: 'FILE', colorClass: 'text-[var(--text-muted)]', fileName, dirPath };
}

/**
 * 计算两段源码的行级增删统计（针对流式高频调用做了轻量优化，超大文件自动走频次快速估算避免阻塞主线程）。
 */
export function computeLineStats(
  oldContent: string | undefined,
  newContent: string,
  action: 'upsert' | 'delete' = 'upsert',
): { added: number; removed: number; isNew: boolean } {
  if (action === 'delete') {
    const oldLines = splitLines(oldContent ?? '');
    return { added: 0, removed: oldLines.length, isNew: false };
  }
  if (oldContent === undefined) {
    const newLines = splitLines(newContent);
    return { added: newLines.length, removed: 0, isNew: true };
  }
  if (oldContent === newContent) {
    return { added: 0, removed: 0, isNew: false };
  }

  const a = splitLines(oldContent);
  const b = splitLines(newContent);

  // 先裁掉公共前后缀大幅压缩矩阵规模
  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  if (midA.length === 0) {
    return { added: midB.length, removed: 0, isNew: false };
  }
  if (midB.length === 0) {
    return { added: 0, removed: midA.length, isNew: false };
  }

  // 常规前端文件规模内精确 LCS；超过阈值回退 O(N) 多重集匹配保证流式零卡顿
  if (midA.length * midB.length <= 200_000) {
    const m = midA.length;
    const n = midB.length;
    let prev = new Uint32Array(n + 1);
    let curr = new Uint32Array(n + 1);
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        if (midA[i - 1] === midB[j - 1]) {
          curr[j] = prev[j - 1] + 1;
        } else {
          curr[j] = prev[j] >= curr[j - 1] ? prev[j] : curr[j - 1];
        }
      }
      const tmp = prev;
      prev = curr;
      curr = tmp;
      curr.fill(0);
    }
    const lcs = prev[n];
    return {
      added: n - lcs,
      removed: m - lcs,
      isNew: false,
    };
  }

  const freq = new Map<string, number>();
  for (const line of midA) {
    freq.set(line, (freq.get(line) ?? 0) + 1);
  }
  let matched = 0;
  for (const line of midB) {
    const cnt = freq.get(line) ?? 0;
    if (cnt > 0) {
      matched++;
      freq.set(line, cnt - 1);
    }
  }
  return {
    added: midB.length - matched,
    removed: midA.length - matched,
    isNew: false,
  };
}

/**
 * 计算完整逐行 Diff（用于右侧「审阅 / 变更对比」视图）。
 */
export function computeFullLineDiff(
  oldContent: string | undefined,
  newContent: string | undefined,
  path: string,
): FileDiffDetail {
  const isDeleted = newContent === undefined;
  const isNew = oldContent === undefined && !isDeleted;

  if (isDeleted) {
    const oldLines = splitLines(oldContent ?? '');
    return {
      path,
      action: 'delete',
      added: 0,
      removed: oldLines.length,
      isNew: false,
      lines: oldLines.map((text, idx) => ({
        type: 'remove',
        oldLine: idx + 1,
        newLine: null,
        text,
      })),
    };
  }

  if (isNew) {
    const newLines = splitLines(newContent);
    return {
      path,
      action: 'upsert',
      added: newLines.length,
      removed: 0,
      isNew: true,
      lines: newLines.map((text, idx) => ({
        type: 'add',
        oldLine: null,
        newLine: idx + 1,
        text,
      })),
    };
  }

  const a = splitLines(oldContent ?? '');
  const b = splitLines(newContent);

  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const result: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) {
    result.push({ type: 'context', oldLine: i + 1, newLine: i + 1, text: a[i] });
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  let added = 0;
  let removed = 0;

  if (midA.length * midB.length <= 250_000) {
    const m = midA.length;
    const n = midB.length;
    const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        result.push({
          type: 'context',
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
          text: midA[i],
        });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        result.push({
          type: 'remove',
          oldLine: prefix + i + 1,
          newLine: null,
          text: midA[i],
        });
        removed++;
        i++;
      } else {
        result.push({
          type: 'add',
          oldLine: null,
          newLine: prefix + j + 1,
          text: midB[j],
        });
        added++;
        j++;
      }
    }
    while (i < m) {
      result.push({ type: 'remove', oldLine: prefix + i + 1, newLine: null, text: midA[i] });
      removed++;
      i++;
    }
    while (j < n) {
      result.push({ type: 'add', oldLine: null, newLine: prefix + j + 1, text: midB[j] });
      added++;
      j++;
    }
  } else {
    for (let i = 0; i < midA.length; i++) {
      result.push({ type: 'remove', oldLine: prefix + i + 1, newLine: null, text: midA[i] });
      removed++;
    }
    for (let j = 0; j < midB.length; j++) {
      result.push({ type: 'add', oldLine: null, newLine: prefix + j + 1, text: midB[j] });
      added++;
    }
  }

  const suffixStartA = a.length - suffix;
  const suffixStartB = b.length - suffix;
  for (let k = 0; k < suffix; k++) {
    result.push({
      type: 'context',
      oldLine: suffixStartA + k + 1,
      newLine: suffixStartB + k + 1,
      text: a[suffixStartA + k],
    });
  }

  return {
    path,
    action: 'upsert',
    added,
    removed,
    isNew: false,
    lines: result,
  };
}
