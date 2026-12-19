import type { DatabaseSync } from 'node:sqlite';
import type { CompactSessionResponse, ContextCompactionStatus, Message } from '@snapbuild/shared';
import {
  getSession,
  getSessionContextSummary,
  insertSystemMessage,
  listMessages,
  updateSessionContextSummary,
} from '../db/repositories.js';
import { AppError } from '../utils/httpError.js';

export const CONTEXT_BUDGET_TOKENS = 100_000;
export const AUTO_COMPACT_MESSAGE_THRESHOLD = 10;
export const AUTO_COMPACT_USAGE_PERCENT_THRESHOLD = 75;
export const KEEP_RECENT_MESSAGES = 6;
const MAX_SUMMARY_CHARS = 3000;
export const COMPACT_SYSTEM_PREFIX = '[CONTEXT_COMPACTED]';

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  let otherCount = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjkCount += 1;
    } else {
      otherCount += 1;
    }
  }
  return Math.ceil(cjkCount / 1.5 + otherCount / 4);
}

function isEffectiveHistoryMessage(m: Message): boolean {
  if (m.status !== 'completed') return false;
  if (!m.content || !m.content.trim()) return false;
  if (m.role === 'system' && m.content.startsWith(COMPACT_SYSTEM_PREFIX)) return false;
  return m.role === 'user' || m.role === 'assistant' || m.role === 'system';
}

function buildCompactBullet(msg: Message): string {
  const clean = msg.content
    .replace(/<snap_artifact[\s\S]*?<\/snap_artifact>/gi, '[已生成项目代码快照]')
    .replace(/```[\s\S]*?```/g, '[代码块]')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  const maxLen = msg.role === 'user' ? 180 : 150;
  const body = clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
  const label = msg.role === 'user' ? '用户需求' : msg.role === 'assistant' ? '变更结果' : '系统记录';
  return `- ${label}：${body}`;
}

function mergeSummary(existingSummary: string, newBullets: string[]): string {
  const lines: string[] = [];
  if (existingSummary.trim()) {
    for (const line of existingSummary.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed) lines.push(trimmed);
    }
  }
  const seen = new Set(lines);
  for (const bullet of newBullets) {
    if (bullet && !seen.has(bullet)) {
      lines.push(bullet);
      seen.add(bullet);
    }
  }

  let joined = lines.join('\n');
  // 超长时保留首条核心目标与最新若干条演进记录，避免丢掉最初定位
  if (joined.length > MAX_SUMMARY_CHARS && lines.length > 4) {
    const first = lines[0];
    const tail: string[] = [];
    let budget = MAX_SUMMARY_CHARS - first.length - 40;
    for (let i = lines.length - 1; i >= 1; i--) {
      const candidate = lines[i];
      if (candidate.length + 1 > budget) break;
      tail.unshift(candidate);
      budget -= candidate.length + 1;
    }
    joined = [first, '- ...(早期中间步骤已合并)', ...tail].join('\n');
  }
  return joined.slice(0, MAX_SUMMARY_CHARS);
}

export function computeSessionContextStatus(
  db: DatabaseSync,
  sessionId: string,
): ContextCompactionStatus {
  const summaryRow = getSessionContextSummary(db, sessionId);
  const allMessages = listMessages(db, sessionId).filter(isEffectiveHistoryMessage);
  const recentMessages =
    summaryRow.compactedCount > 0
      ? allMessages.slice(Math.max(0, Math.min(summaryRow.compactedCount, allMessages.length)))
      : allMessages;

  // 系统提示词与工具基线约 6,500 tokens + 摘要 + 未压缩近期消息
  let estimatedTokens = 6_500 + estimateTextTokens(summaryRow.summary);
  for (const m of recentMessages) {
    estimatedTokens += estimateTextTokens(m.content) + 40;
  }

  const usagePercent = Math.min(100, Math.round((estimatedTokens / CONTEXT_BUDGET_TOKENS) * 100));

  return {
    hasSummary: summaryRow.summary.trim().length > 0,
    summaryText: summaryRow.summary.trim() ? summaryRow.summary : null,
    compactedMessageCount: summaryRow.compactedCount,
    estimatedTokens,
    contextBudgetTokens: CONTEXT_BUDGET_TOKENS,
    usagePercent,
    updatedAt: summaryRow.updatedAt,
  };
}

export function compactSessionContext(
  db: DatabaseSync,
  sessionId: string,
  ownerId?: string,
  opts?: { force?: boolean; strictOwnerMatch?: boolean; insertSystemRecord?: boolean },
): CompactSessionResponse & {
  systemMessage?: Message;
  usagePercentBefore: number;
  didCompact: boolean;
} {
  const session = getSession(db, sessionId, ownerId, opts?.strictOwnerMatch);
  if (!session) {
    throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
  }

  const beforeStatus = computeSessionContextStatus(db, sessionId);
  const summaryRow = getSessionContextSummary(db, sessionId);
  const effectiveMessages = listMessages(db, sessionId).filter(isEffectiveHistoryMessage);

  const keepCount = opts?.force
    ? Math.min(4, Math.max(2, Math.floor(effectiveMessages.length / 2)))
    : KEEP_RECENT_MESSAGES;

  const targetCompactEnd = Math.max(0, effectiveMessages.length - keepCount);
  const prevCompacted = Math.min(summaryRow.compactedCount, effectiveMessages.length);

  if (targetCompactEnd <= prevCompacted && !opts?.force) {
    return {
      ok: true,
      sessionId,
      summary: summaryRow.summary,
      compactedMessageCount: summaryRow.compactedCount,
      usagePercent: beforeStatus.usagePercent,
      usagePercentBefore: beforeStatus.usagePercent,
      didCompact: false,
    };
  }

  const sliceStart = targetCompactEnd > prevCompacted ? prevCompacted : 0;
  const sliceEnd =
    targetCompactEnd > prevCompacted
      ? targetCompactEnd
      : Math.max(0, effectiveMessages.length - Math.min(2, effectiveMessages.length));

  const toCompact = effectiveMessages.slice(sliceStart, sliceEnd);
  if (toCompact.length === 0) {
    return {
      ok: true,
      sessionId,
      summary: summaryRow.summary,
      compactedMessageCount: summaryRow.compactedCount,
      usagePercent: beforeStatus.usagePercent,
      usagePercentBefore: beforeStatus.usagePercent,
      didCompact: false,
    };
  }

  const bullets = toCompact.map(buildCompactBullet).filter(Boolean);
  const baseSummary = targetCompactEnd > prevCompacted ? summaryRow.summary : '';
  const merged = mergeSummary(baseSummary, bullets);
  const nextCompactedCount = Math.max(prevCompacted, sliceEnd);
  const now = Date.now();

  updateSessionContextSummary(db, sessionId, merged, nextCompactedCount, now);

  const afterStatus = computeSessionContextStatus(db, sessionId);
  let systemMessage: Message | undefined;
  if (opts?.insertSystemRecord !== false) {
    const sysContent = `${COMPACT_SYSTEM_PREFIX} 已将早期 ${nextCompactedCount} 条历史对话压缩为滚动记忆摘要（上下文占比 ${beforeStatus.usagePercent}% → ${afterStatus.usagePercent}%）。\n\n${merged}`;
    systemMessage = insertSystemMessage(db, sessionId, sysContent, session.activeVersionId, null);
  }

  return {
    ok: true,
    sessionId,
    summary: merged,
    compactedMessageCount: nextCompactedCount,
    usagePercent: afterStatus.usagePercent,
    usagePercentBefore: beforeStatus.usagePercent,
    didCompact: true,
    systemMessage,
  };
}
