import type {
  AgentMode,
  AgentPlanSummary,
  AgentRunCheckpointSummary,
  AgentStopReason,
  ApprovalDecision,
  AskUserQuestionItem,
  GenerationRun,
  Message,
  QuestionAnswerItem,
  QuestionResolutionStatus,
  Session,
  SessionSummary,
  Version,
  VersionFile,
  VisualInspectAnchor,
} from '@snapbuild/shared';
import { computeLineStats, type FileDiffSummary } from '../lib/fileDiff';
import { isAuthBlockingError, useAuthStore } from './useAuthStore';
import type { StreamingFileState } from './useStreamStore';
import { toast } from './useToastStore';

export { isAuthBlockingError };

export interface RunOutcomeInfo {
  stopReason: AgentStopReason;
  continuationCount: number;
  canContinue: boolean;
  checkpointSummary: AgentRunCheckpointSummary | null;
}

export const AGENT_MODE_STORAGE_KEY = 'snapbuild-agent-mode';
export const AUTO_HEAL_STORAGE_KEY = 'snapbuild-auto-heal';
export const AUTO_HEALED_VERSIONS_STORAGE_KEY = 'snapbuild_auto_healed_versions_v1';
export const MAX_PERSISTED_AUTO_HEALED_VERSIONS = 100;
export const DISMISSED_ANNOUNCEMENT_KEY = 'snapbuild-dismissed-announcement';
export const MAX_SELECTED_SKILLS = 3;
export const MAX_INSPECT_ANCHORS = 3;
export const MAX_CONSOLE_LOGS = 100;

const SNAPBUILD_PLAN_COMMENT_RE = /<!--\s*SNAPBUILD_PLAN_JSON:([\s\S]*?)-->/g;

// 与后端 Agent 降级与协议兜底步骤名对齐，确保实时流与刷新回放渲染一致
export const FALLBACK_TOOL_NAMES = new Set(['fallback', 'fallback_fast', 'protocol_extract']);

export const QUOTA_EXCEEDED_CODES = new Set([
  'DAILY_RUN_QUOTA_EXCEEDED',
  'DAILY_TOKEN_QUOTA_EXCEEDED',
]);

export function extractPlanFromMessageContent(content: string): AgentPlanSummary | null {
  if (!content || !content.includes('SNAPBUILD_PLAN_JSON:')) return null;
  SNAPBUILD_PLAN_COMMENT_RE.lastIndex = 0;
  let lastRaw: string | null = null;
  let match: RegExpExecArray | null;
  while ((match = SNAPBUILD_PLAN_COMMENT_RE.exec(content)) !== null) {
    if (match[1]) lastRaw = match[1].trim();
  }
  if (!lastRaw) return null;
  try {
    const parsed = JSON.parse(lastRaw) as Partial<AgentPlanSummary>;
    if (parsed && typeof parsed.title === 'string' && typeof parsed.goal === 'string') {
      const styleSkills = Array.isArray(parsed.styleSkills)
        ? parsed.styleSkills.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        : [];
      const styleSpecPaths = Array.isArray(parsed.styleSpecPaths)
        ? parsed.styleSpecPaths.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        : [];
      const visualDirection =
        typeof parsed.visualDirection === 'string' && parsed.visualDirection.trim()
          ? parsed.visualDirection.trim()
          : undefined;
      return {
        title: parsed.title,
        goal: parsed.goal,
        files: Array.isArray(parsed.files) ? parsed.files : [],
        steps: Array.isArray(parsed.steps) ? parsed.steps : [],
        ...(Array.isArray(parsed.risks) && parsed.risks.length > 0 ? { risks: parsed.risks } : {}),
        ...(visualDirection ? { visualDirection } : {}),
        ...(styleSkills.length > 0 ? { styleSkills } : {}),
        ...(styleSpecPaths.length > 0 ? { styleSpecPaths } : {}),
      };
    }
  } catch {
    // 忽略格式异常的计划注释
  }
  return null;
}

export function stripPlanCommentFromContent(content: string): string {
  if (!content) return content;
  let cleaned = content;
  if (cleaned.includes('SNAPBUILD_PLAN_JSON:')) {
    cleaned = cleaned.replace(/<!--\s*SNAPBUILD_PLAN_JSON:[\s\S]*?-->/g, '');
  }
  if (cleaned.includes('snap_suggestions')) {
    cleaned = cleaned
      .replace(/<!--\s*snap_suggestions:[\s\S]*?-->/g, '')
      .replace(/<snap_suggestions>[\s\S]*?<\/snap_suggestions>/gi, '')
      .replace(/<snap_suggestions>[\s\S]*$/gi, '');
  }
  return cleaned.trim();
}

export function extractSuggestionsFromMessageContent(content: string): string[] {
  if (!content || !content.includes('snap_suggestions')) return [];

  const decodeBase64Utf8 = (b64: string): string => {
    const binary = window.atob(b64);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return new TextDecoder('utf-8').decode(bytes);
  };

  const commentRe = /<!--\s*snap_suggestions:([A-Za-z0-9+/=]+)\s*-->/g;
  let match: RegExpExecArray | null;
  let lastB64: string | null = null;
  while ((match = commentRe.exec(content)) !== null) {
    if (match[1]) lastB64 = match[1];
  }
  if (lastB64) {
    try {
      const parsed = JSON.parse(decodeBase64Utf8(lastB64)) as unknown;
      if (Array.isArray(parsed)) {
        return parsed
          .filter((x): x is string => typeof x === 'string' && x.trim().length >= 2)
          .map((s) => s.trim().slice(0, 64))
          .slice(0, 3);
      }
    } catch {
      // ignore malformed suggestion comment
    }
  }

  const tagRe = /<snap_suggestions>\s*([\s\S]*?)\s*<\/snap_suggestions>/gi;
  let tagMatch: RegExpExecArray | null;
  let lastInner: string | null = null;
  while ((tagMatch = tagRe.exec(content)) !== null) {
    if (tagMatch[1]) lastInner = tagMatch[1].trim();
  }
  if (lastInner) {
    try {
      const parsed = JSON.parse(lastInner) as unknown;
      if (Array.isArray(parsed)) {
        return parsed
          .filter((x): x is string => typeof x === 'string' && x.trim().length >= 2)
          .map((s) => s.trim().slice(0, 64))
          .slice(0, 3);
      }
    } catch {
      // ignore
    }
  }
  return [];
}

export function encodeSuggestionsCommentForClient(suggestions: string[]): string {
  const clean = suggestions
    .map((s) => s.trim().slice(0, 64))
    .filter((s) => s.length >= 2)
    .slice(0, 3);
  if (clean.length === 0) return '';
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(clean));
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    return `<!-- snap_suggestions:${window.btoa(binary)} -->`;
  } catch {
    return '';
  }
}

export function extractPlansByMessage(messages: Message[]): Record<string, AgentPlanSummary> {
  const map: Record<string, AgentPlanSummary> = {};
  for (const msg of messages) {
    if (msg.role !== 'assistant' || !msg.content) continue;
    const plan = extractPlanFromMessageContent(msg.content);
    if (plan) {
      map[msg.id] = plan;
    }
  }
  return map;
}

export function readInitialAutoHealEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const saved = window.localStorage.getItem(AUTO_HEAL_STORAGE_KEY);
    if (saved === '0' || saved === 'false') return false;
    if (saved === '1' || saved === 'true') return true;
  } catch {
    // ignore storage error
  }
  return true;
}

export function persistAutoHealEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AUTO_HEAL_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage error
  }
}

const SKIP_STYLE_PREVIEW_STORAGE_KEY = 'snapbuild_skip_style_preview_v1';

export function readInitialSkipStylePreview(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const saved = window.localStorage.getItem(SKIP_STYLE_PREVIEW_STORAGE_KEY);
    return saved === '1' || saved === 'true';
  } catch {
    return false;
  }
}

export function persistSkipStylePreview(skip: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SKIP_STYLE_PREVIEW_STORAGE_KEY, skip ? '1' : '0');
  } catch {
    // ignore storage error
  }
}

export function readInitialAutoHealedVersionIds(): Record<string, boolean> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.sessionStorage.getItem(AUTO_HEALED_VERSIONS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    const map: Record<string, boolean> = {};
    if (Array.isArray(parsed)) {
      const recent = parsed
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .slice(-MAX_PERSISTED_AUTO_HEALED_VERSIONS);
      for (const id of recent) {
        map[id] = true;
      }
      return map;
    }
    if (parsed && typeof parsed === 'object') {
      const keys = Object.keys(parsed as Record<string, unknown>)
        .filter((key) => Boolean((parsed as Record<string, unknown>)[key]) && key.trim().length > 0)
        .slice(-MAX_PERSISTED_AUTO_HEALED_VERSIONS);
      for (const id of keys) {
        map[id] = true;
      }
      return map;
    }
  } catch {
    // ignore sessionStorage error
  }
  return {};
}

export function persistAutoHealedVersionIds(
  idsMap: Record<string, boolean>,
): Record<string, boolean> {
  // 仅保留最近 100 条已自愈版本记录，防止刷新后重复自愈且避免 sessionStorage 无限增长
  const keys = Object.keys(idsMap).filter((key) => Boolean(idsMap[key]) && key.trim().length > 0);
  const recentKeys = keys.slice(-MAX_PERSISTED_AUTO_HEALED_VERSIONS);
  const nextMap: Record<string, boolean> = {};
  for (const id of recentKeys) {
    nextMap[id] = true;
  }
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(AUTO_HEALED_VERSIONS_STORAGE_KEY, JSON.stringify(recentKeys));
    } catch {
      // ignore sessionStorage error
    }
  }
  return nextMap;
}

export function collectEffectiveDraftPaths(
  baseFiles: VersionFile[],
  draftFiles: Record<string, string>,
  draftDeletedPaths: string[],
): Set<string> {
  const deletedSet = new Set(draftDeletedPaths);
  const effectivePaths = new Set<string>();
  for (const f of baseFiles) {
    if (!deletedSet.has(f.path)) {
      effectivePaths.add(f.path);
    }
  }
  for (const p of Object.keys(draftFiles)) {
    if (!deletedSet.has(p)) {
      effectivePaths.add(p);
    }
  }
  return effectivePaths;
}

export function findPathPrefixConflict(
  cleanPath: string,
  effectivePaths: Iterable<string>,
): { conflictPath: string; relation: 'is_ancestor_of' | 'is_descendant_of' } | null {
  for (const p of effectivePaths) {
    if (p.startsWith(`${cleanPath}/`)) {
      return { conflictPath: p, relation: 'is_ancestor_of' };
    }
    if (cleanPath.startsWith(`${p}/`)) {
      return { conflictPath: p, relation: 'is_descendant_of' };
    }
  }
  return null;
}

export function hasUnsavedCodeDraftState(
  draftFiles: Record<string, string>,
  draftDeletedPaths: string[],
): boolean {
  return Object.keys(draftFiles).length > 0 || draftDeletedPaths.length > 0;
}

export function confirmDiscardUnsavedDrafts(message: string): boolean {
  if (typeof window === 'undefined' || typeof window.confirm !== 'function') {
    return true;
  }
  return window.confirm(message);
}

export function normalizeDraftPath(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\/{2,}/g, '/');
  if (!cleaned || cleaned.length > 260) return null;
  const parts = cleaned.split('/');
  if (parts.some((seg) => !seg || seg === '.' || seg === '..')) return null;
  return cleaned;
}

export function sanitizeInspectAnchorsForApi(
  anchors: VisualInspectAnchor[] | undefined,
): VisualInspectAnchor[] | undefined {
  if (!anchors || anchors.length === 0) return undefined;
  const sanitized: VisualInspectAnchor[] = [];
  const seen = new Set<string>();
  for (const item of anchors) {
    if (sanitized.length >= MAX_INSPECT_ANCHORS) break;
    const id = (item.id || `anchor-${sanitized.length + 1}`).trim().slice(0, 64);
    const tagName = (item.tagName || 'div').trim().slice(0, 32);
    if (!id || !tagName || seen.has(id)) continue;
    seen.add(id);
    sanitized.push({
      id,
      tagName,
      ...(item.sourceLoc !== undefined
        ? { sourceLoc: item.sourceLoc ? item.sourceLoc.slice(0, 260) : null }
        : {}),
      ...(item.textPreview ? { textPreview: item.textPreview.slice(0, 160) } : {}),
      ...(item.selectorHint ? { selectorHint: item.selectorHint.slice(0, 200) } : {}),
      ...(item.classPreview ? { classPreview: item.classPreview.slice(0, 160) } : {}),
    });
  }
  return sanitized.length > 0 ? sanitized : undefined;
}

export function sanitizeMentionedFilesForApi(files: string[] | undefined): string[] | undefined {
  if (!files || files.length === 0) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of files) {
    const clean = raw.trim().slice(0, 260);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 10) break;
  }
  return out.length > 0 ? out : undefined;
}

export function formatApprovedPlanText(plan: AgentPlanSummary): string {
  const lines: string[] = [`计划标题：${plan.title}`, `改造目标：${plan.goal}`];
  if (plan.visualDirection && plan.visualDirection.trim()) {
    lines.push(`视觉方向：${plan.visualDirection.trim()}`);
  }
  if (plan.styleSkills && plan.styleSkills.length > 0) {
    lines.push(`沿用视觉风格技能：${plan.styleSkills.join(', ')}`);
  }
  if (plan.styleSpecPaths && plan.styleSpecPaths.length > 0) {
    lines.push(`参考风格规范文件：${plan.styleSpecPaths.join(', ')}`);
  }
  if (plan.files.length > 0) {
    lines.push('涉及文件：');
    for (const f of plan.files) {
      const act = f.action === 'create' ? '新增' : f.action === 'delete' ? '删除' : '修改';
      lines.push(`- [${act}] ${f.path}：${f.description}`);
    }
  }
  if (plan.steps.length > 0) {
    lines.push('实施步骤：');
    plan.steps.forEach((step, idx) => {
      lines.push(`${idx + 1}. ${step}`);
    });
  }
  if (plan.risks && plan.risks.length > 0) {
    lines.push('风险与注意事项：');
    for (const risk of plan.risks) {
      lines.push(`- ${risk}`);
    }
  }
  return lines.join('\n').slice(0, 3900);
}

export function readDismissedAnnouncement(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(DISMISSED_ANNOUNCEMENT_KEY);
  } catch {
    return null;
  }
}

export function persistDismissedAnnouncement(text: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(DISMISSED_ANNOUNCEMENT_KEY, text);
  } catch {
    // ignore storage error
  }
}

export function readInitialAgentMode(): AgentMode {
  if (typeof window === 'undefined') return 'agent';
  try {
    const saved = window.localStorage.getItem(AGENT_MODE_STORAGE_KEY);
    if (saved === 'agent' || saved === 'fast' || saved === 'plan') return saved;
  } catch {
    // ignore storage error
  }
  return 'agent';
}

export function persistAgentMode(mode: AgentMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AGENT_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore storage error
  }
}

export function countLines(content: string): number {
  if (!content) return 0;
  return content.split('\n').length;
}

export function sortVersionsAsc(list: Version[]): Version[] {
  return [...list].sort((a, b) => a.versionNumber - b.versionNumber);
}

export function upsertVersion(list: Version[], next: Version): Version[] {
  const exists = list.some((v) => v.id === next.id);
  const merged = exists ? list.map((v) => (v.id === next.id ? next : v)) : [...list, next];
  return sortVersionsAsc(merged);
}

export function toSessionSummary(
  session: Session,
  activeVersionNumber: number | null,
): SessionSummary {
  return {
    ...session,
    activeVersionNumber,
  };
}

export function upsertSessionSummary(
  list: SessionSummary[],
  summary: SessionSummary,
): SessionSummary[] {
  const filtered = list.filter((item) => item.id !== summary.id);
  return [summary, ...filtered].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function pickInitialFilePath(
  files: VersionFile[],
  entryFile?: string | null,
  preferredPath?: string | null,
): string | null {
  if (files.length === 0) return null;
  if (preferredPath && files.some((f) => f.path === preferredPath)) {
    return preferredPath;
  }
  if (entryFile && files.some((f) => f.path === entryFile)) {
    return entryFile;
  }
  return files[0].path;
}

export function getDefaultSidebarOpen(): boolean {
  if (typeof window === 'undefined') return true;
  return window.innerWidth >= 1180;
}

export function readSessionIdFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get('session');
}

export function syncSessionUrl(sessionId: string | null): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (sessionId) {
    url.searchParams.set('session', sessionId);
  } else {
    url.searchParams.delete('session');
  }
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
}

export function indexRunsByMessage(
  runs: GenerationRun[] | undefined,
  messages: Message[],
): Record<string, GenerationRun> {
  const map: Record<string, GenerationRun> = {};
  if (!runs || runs.length === 0) return map;

  const byRunId = new Map<string, GenerationRun>();
  for (const run of runs) {
    byRunId.set(run.id, run);
    if (run.messageId) {
      map[run.messageId] = run;
    }
  }
  for (const msg of messages) {
    if (msg.runId && !map[msg.id]) {
      const matched = byRunId.get(msg.runId);
      if (matched) {
        map[msg.id] = matched;
      }
    }
  }
  return map;
}

export function extractRunOutcomes(runs: GenerationRun[] | undefined): Record<string, RunOutcomeInfo> {
  const map: Record<string, RunOutcomeInfo> = {};
  if (!runs || runs.length === 0) return map;
  for (const run of runs) {
    if (
      run.stopReason !== undefined ||
      run.continuationCount !== undefined ||
      run.canContinue !== undefined ||
      run.checkpointSummary !== undefined
    ) {
      map[run.id] = {
        stopReason:
          run.stopReason ??
          (run.status === 'error' ? 'error' : run.status === 'aborted' ? 'aborted' : 'completed'),
        continuationCount: run.continuationCount ?? 0,
        canContinue: Boolean(run.canContinue),
        checkpointSummary: run.checkpointSummary ?? null,
      };
    }
  }
  return map;
}

export function extractSkillSlugFromArgs(
  argsPreview: Record<string, unknown> | undefined,
): string | null {
  if (!argsPreview) return null;
  const raw = argsPreview.slug ?? argsPreview.skill ?? argsPreview.skillSlug ?? argsPreview.name;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

export function formatVerifySummary(data: {
  ok: boolean;
  errorCount: number;
  errors?: string[];
  warnings?: string[];
}): string {
  const lines: string[] = [];
  if (data.ok) {
    lines.push('构建预检通过');
  } else {
    lines.push(`检测到 ${data.errorCount || data.errors?.length || 1} 处构建错误`);
  }
  if (data.errors && data.errors.length > 0) {
    for (const err of data.errors) {
      lines.push(`• ${err}`);
    }
  }
  if (data.warnings && data.warnings.length > 0) {
    for (const warn of data.warnings) {
      lines.push(`⚠ ${warn}`);
    }
  }
  return lines.join('\n');
}

export function formatApprovalDecisionSummary(
  decision: ApprovalDecision,
  reason?: string,
): string {
  const base =
    decision === 'approve_once'
      ? '已允许本次执行'
      : decision === 'approve_session'
        ? '已授权本会话始终允许'
        : decision === 'reject'
          ? '用户已拒绝执行'
          : decision === 'timeout'
            ? '等待确认超时，已自动跳过'
            : '生成已中止，审批取消';
  return reason?.trim() ? `${base}：${reason.trim()}` : base;
}

export function formatQuestionResolutionSummary(
  status: QuestionResolutionStatus,
  summary?: string,
): string {
  const cleaned = summary?.trim();
  if (cleaned) return cleaned;
  switch (status) {
    case 'answered':
      return '已确认需求细节';
    case 'skipped':
      return '已跳过提问，按推荐方案继续';
    case 'timeout_auto_proceed':
      return '等待回答超时，已按推荐方案继续';
    case 'timeout_paused':
      return '等待回答超时，已暂停并保存进度';
    case 'aborted':
      return '生成已中止，提问取消';
  }
}

export function buildQuestionAnswersPreview(
  questions: AskUserQuestionItem[],
  action: 'submit' | 'skip',
  answers?: QuestionAnswerItem[],
  freeformReply?: string,
): {
  summary: string;
  formattedAnswers: Array<{
    questionId: string;
    header?: string;
    selectedLabels: string[];
    customText?: string;
  }>;
} {
  if (action === 'skip') {
    return {
      summary: '已跳过提问，按推荐方案继续',
      formattedAnswers: [],
    };
  }

  const questionMap = new Map(questions.map((q) => [q.id, q]));
  const formattedAnswers = (answers ?? []).map((ans) => {
    const matched = questionMap.get(ans.questionId);
    const trimmedCustom = ans.customText?.trim();
    return {
      questionId: ans.questionId,
      ...(matched?.header ? { header: matched.header } : {}),
      selectedLabels: [...ans.selectedLabels],
      ...(trimmedCustom ? { customText: trimmedCustom } : {}),
    };
  });

  const parts: string[] = [];
  for (const item of formattedAnswers) {
    const values = [
      ...item.selectedLabels,
      ...(item.customText ? [item.customText] : []),
    ];
    if (values.length === 0) continue;
    parts.push(item.header ? `${item.header}：${values.join('、')}` : values.join('、'));
  }

  const trimmedReply = freeformReply?.trim();
  if (trimmedReply) {
    parts.push(parts.length > 0 ? `补充：${trimmedReply}` : `直接回复：${trimmedReply}`);
  }

  return {
    summary: parts.length > 0 ? parts.join(' · ') : '已确认需求细节',
    formattedAnswers,
  };
}

export function formatPausedQuestionResumeMessage(
  questions: AskUserQuestionItem[] | undefined,
  action: 'submit' | 'skip',
  answers?: QuestionAnswerItem[],
  userHint?: string,
): string {
  const trimmedHint = userHint?.trim();
  if (action === 'skip') {
    return trimmedHint
      ? `跳过提问，按推荐方案继续执行（补充：${trimmedHint}）`
      : '跳过提问，按推荐方案继续执行';
  }

  const questionMap = new Map((questions ?? []).map((q) => [q.id, q]));
  const lines: string[] = [];
  for (const ans of answers ?? []) {
    const matched = questionMap.get(ans.questionId);
    const values = [
      ...ans.selectedLabels,
      ...(ans.customText?.trim() ? [ans.customText.trim()] : []),
    ];
    if (values.length === 0) continue;
    const prefix = matched?.header || matched?.question;
    lines.push(prefix ? `${prefix}：${values.join('、')}` : values.join('、'));
  }

  if (trimmedHint) {
    lines.push(trimmedHint);
  }

  return lines.length > 0 ? lines.join('\n') : '已确认需求细节，继续执行';
}

export function isServerRunId(runId: string | null | undefined): runId is string {
  return Boolean(runId && !runId.startsWith('run-local-') && !runId.startsWith('run-aborted-'));
}

export function handleQuotaOrTrialError(
  code: string | undefined,
  message: string,
  openByok: () => void,
  allowUserByok = true,
): boolean {
  if (!code) return false;
  if (QUOTA_EXCEEDED_CODES.has(code)) {
    const authState = useAuthStore.getState();
    const allowByok = allowUserByok !== false && authState.quota?.allowUserByok !== false;
    const title =
      code === 'DAILY_TOKEN_QUOTA_EXCEEDED'
        ? '今日站点 Token 额度已用完'
        : '今日站点生成次数已用完';
    const desc =
      authState.authenticated && allowByok
        ? '你可以配置个人 API Key (BYOK) 继续不限次生成，明日零点站点额度将自动重置。'
        : message || '今日站点托管额度已达上限，请明日再试。';
    toast.warning(
      title,
      desc,
      authState.authenticated && allowByok
        ? {
            label: '配置个人 Key',
            onClick: openByok,
          }
        : undefined,
    );
    void authState.refreshQuota();
    return true;
  }
  if (code === 'GUEST_TRIAL_EXCEEDED' || code === 'GUEST_QUOTA_EXCEEDED') {
    const authState = useAuthStore.getState();
    toast.warning('游客免费试玩次数已用完', '登录账号即可解锁每日免费生成额度与云端历史记录');
    authState.openAuthModal('login', '游客试玩次数已用完，登录后即可继续生成');
    void authState.fetchMe();
    return true;
  }
  return false;
}

/**
 * 计算本轮最终文件变更摘要（对比基准快照），兼容快速流式与 Agent 工具写改两种模式。
 */
export function computeStreamingDiffs(params: {
  baseFiles: Record<string, string>;
  newFiles: VersionFile[];
  streamingFileOrder: string[];
  streamingFiles: Record<string, StreamingFileState>;
}): FileDiffSummary[] {
  const { baseFiles, newFiles, streamingFileOrder, streamingFiles } = params;
  const newMap = new Map(newFiles.map((f) => [f.path, f.content]));
  const hasStreamedFiles = streamingFileOrder.length > 0;
  const orderedPaths = hasStreamedFiles
    ? streamingFileOrder
    : Array.from(new Set([...newFiles.map((f) => f.path), ...Object.keys(baseFiles)]));

  const changeSummaries: FileDiffSummary[] = [];
  for (const p of orderedPaths) {
    const streamEntry = streamingFiles[p];
    const oldContent = baseFiles[p];
    const newContent = newMap.get(p);
    if (streamEntry?.action === 'delete' || newContent === undefined) {
      if (oldContent === undefined) continue;
      const stats = computeLineStats(oldContent, '', 'delete');
      changeSummaries.push({
        path: p,
        action: 'delete',
        added: 0,
        removed: stats.removed,
        isNew: false,
        completed: true,
      });
    } else {
      if (!hasStreamedFiles && oldContent !== undefined && oldContent === newContent) {
        continue;
      }
      const stats = computeLineStats(oldContent, newContent, 'upsert');
      changeSummaries.push({
        path: p,
        action: 'upsert',
        added: stats.added,
        removed: stats.removed,
        isNew: stats.isNew,
        completed: true,
      });
    }
  }
  return changeSummaries;
}
