import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  AskUserQuestionItem,
  GenerateSSEEvent,
  PendingQuestionSnapshot,
  QuestionAnswerItem,
  QuestionResolutionStatus,
  QuestionTimeoutAction,
  StyleDirectionCardOption,
  SubmitQuestionAnswerRequest,
} from '@snapbuild/shared';
import { createGenerationStep } from '../db/repositories.js';

export const DEFAULT_QUESTION_TIMEOUT_SEC = 300;
export const MIN_QUESTION_TIMEOUT_SEC = 60;
export const MAX_QUESTION_TIMEOUT_SEC = 600;

export interface ResolvedQuestionAnswer {
  questionId: string;
  header?: string;
  selectedLabels: string[];
  customText?: string;
}

interface InternalQuestionResolution {
  status: QuestionResolutionStatus;
  answers?: ResolvedQuestionAnswer[];
  freeformReply?: string;
}

interface PendingQuestionEntry {
  questionId: string;
  runId: string;
  sessionId: string;
  stepIndex: number;
  callId: string;
  title?: string;
  questions: AskUserQuestionItem[];
  styleDirections?: StyleDirectionCardOption[];
  expiresAt: number;
  timeoutAction: QuestionTimeoutAction;
  settle: (outcome: InternalQuestionResolution) => void;
}

export interface RequestQuestionParams {
  db: DatabaseSync;
  sessionId: string;
  runId: string;
  stepIndex: number;
  callId: string;
  title?: string;
  questions: AskUserQuestionItem[];
  styleDirections?: StyleDirectionCardOption[];
  timeoutSec?: number;
  /** 仅用于测试或精确控制超时毫秒数；未传入时按 timeoutSec 裁剪至 60~600 秒 */
  timeoutMs?: number;
  timeoutAction?: QuestionTimeoutAction;
  signal: AbortSignal;
  emit: (event: GenerateSSEEvent) => Promise<void> | void;
}

export interface RequestQuestionOutcome {
  status: QuestionResolutionStatus;
  questionId: string | null;
  summary: string;
  answers?: ResolvedQuestionAnswer[];
  freeformReply?: string;
  createdAt: number;
  durationMs: number;
}

function truncateText(text: string, maxLen: number): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLen)}…`;
}

function getRecommendedLabel(question: AskUserQuestionItem): string {
  const recommended = question.options.find((opt) => opt.recommended);
  return recommended?.label ?? question.options[0]?.label ?? '推荐默认方案';
}

export function normalizeSubmittedQuestionAnswers(
  questions: AskUserQuestionItem[],
  rawAnswers?: QuestionAnswerItem[],
): ResolvedQuestionAnswer[] {
  if (!Array.isArray(rawAnswers) || rawAnswers.length === 0) {
    return [];
  }

  const questionMap = new Map<string, AskUserQuestionItem>();
  for (const q of questions) {
    questionMap.set(q.id, q);
  }

  const byQuestionId = new Map<string, ResolvedQuestionAnswer>();
  for (const item of rawAnswers) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const qId = typeof item.questionId === 'string' ? item.questionId.trim() : '';
    if (!qId) {
      continue;
    }
    const q = questionMap.get(qId);
    if (!q) {
      continue;
    }

    const rawLabels = Array.isArray(item.selectedLabels) ? item.selectedLabels : [];
    const seenLabels = new Set<string>();
    const cleanLabels: string[] = [];
    for (const rawLabel of rawLabels) {
      if (typeof rawLabel !== 'string') {
        continue;
      }
      const trimmed = rawLabel.trim().slice(0, 120);
      if (!trimmed || seenLabels.has(trimmed)) {
        continue;
      }
      seenLabels.add(trimmed);
      cleanLabels.push(trimmed);
      if (q.selectionMode === 'single') {
        break;
      }
      if (cleanLabels.length >= 6) {
        break;
      }
    }

    const customText =
      q.allowCustomText !== false && typeof item.customText === 'string'
        ? item.customText.trim().slice(0, 1000) || undefined
        : undefined;

    if (cleanLabels.length === 0 && !customText) {
      continue;
    }

    byQuestionId.set(q.id, {
      questionId: q.id,
      header: q.header,
      selectedLabels: cleanLabels,
      ...(customText ? { customText } : {}),
    });
  }

  const ordered: ResolvedQuestionAnswer[] = [];
  for (const q of questions) {
    const resolved = byQuestionId.get(q.id);
    if (resolved) {
      ordered.push(resolved);
    }
  }
  return ordered;
}

export function formatQuestionResolutionSummary(
  questions: AskUserQuestionItem[],
  status: QuestionResolutionStatus,
  answers?: ResolvedQuestionAnswer[],
  freeformReply?: string,
  timeoutSec?: number,
): string {
  switch (status) {
    case 'answered': {
      const list = answers ?? [];
      if (list.length > 0) {
        const snippets = list.map((ans) => {
          const q = questions.find((item) => item.id === ans.questionId);
          const tag = ans.header || q?.header || ans.questionId;
          const parts: string[] = [];
          if (ans.selectedLabels.length > 0) {
            parts.push(ans.selectedLabels.join('/'));
          }
          if (ans.customText) {
            let formattedCustom = truncateText(ans.customText, 36);
            const rawTrim = ans.customText.trim();
            if (rawTrim.startsWith('{') && rawTrim.endsWith('}')) {
              try {
                const obj = JSON.parse(rawTrim) as {
                  themeMode?: string;
                  primaryColor?: string;
                  note?: string;
                };
                const chips: string[] = [];
                if (obj.themeMode === 'dark') chips.push('暗色');
                else if (obj.themeMode === 'light') chips.push('浅色');
                if (typeof obj.primaryColor === 'string' && /^#[0-9a-f]{6}$/i.test(obj.primaryColor)) {
                  chips.push(obj.primaryColor);
                }
                if (typeof obj.note === 'string' && obj.note.trim()) {
                  chips.push(truncateText(obj.note, 24));
                }
                if (chips.length > 0) formattedCustom = chips.join(' / ');
              } catch {
                // ignore
              }
            }
            parts.push(formattedCustom);
          }
          return `${tag}：${parts.join('；')}`;
        });
        const extra = freeformReply ? `；补充：${truncateText(freeformReply, 40)}` : '';
        return truncateText(`已确认 ${list.length} 项需求细节：${snippets.join('；')}${extra}`, 240);
      }
      if (freeformReply) {
        return truncateText(`已收到用户需求补充：${freeformReply}`, 220);
      }
      return '用户已确认提问，按推荐方案继续';
    }
    case 'skipped': {
      if (freeformReply) {
        return truncateText(`已跳过提问（附补充：${freeformReply}），按推荐方案继续`, 220);
      }
      return '已跳过提问，按推荐方案继续';
    }
    case 'timeout_auto_proceed': {
      const secText = timeoutSec ? `${timeoutSec}秒` : '限定时间';
      return `等待回复超时（${secText}），已按推荐方案自动继续`;
    }
    case 'timeout_paused':
      return '等待超时（已暂停待回复）';
    case 'aborted':
      return '澄清提问已随任务中止';
  }
}

export function formatQuestionAnswersForLlm(
  questions: AskUserQuestionItem[],
  outcome: Pick<RequestQuestionOutcome, 'status' | 'answers' | 'freeformReply'>,
): string {
  const answerById = new Map<string, ResolvedQuestionAnswer>();
  for (const ans of outcome.answers ?? []) {
    answerById.set(ans.questionId, ans);
  }

  if (outcome.status === 'answered') {
    const lines: string[] = [
      '用户已回复你的澄清提问，请严格依据以下已确认的需求细节继续推进，不要再次提问：',
    ];
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      const ans = answerById.get(q.id);
      let choiceText: string;
      if (ans && (ans.selectedLabels.length > 0 || ans.customText)) {
        const parts: string[] = [];
        if (ans.selectedLabels.length > 0) {
          parts.push(`已选「${ans.selectedLabels.join('、')}」`);
        }
        if (ans.customText) {
          parts.push(`自定义填写：${ans.customText}`);
        }
        choiceText = parts.join('；');
      } else {
        choiceText = `未单独选择（请采纳推荐项「${getRecommendedLabel(q)}」）`;
      }
      lines.push(`${i + 1}. 【${q.header}】${q.question}\n   -> ${choiceText}`);
    }
    if (outcome.freeformReply) {
      lines.push('', `用户额外补充说明：${outcome.freeformReply}`);
    }
    return lines.join('\n');
  }

  if (outcome.status === 'skipped') {
    const lines: string[] = [
      '用户选择跳过本次澄清提问，请直接采纳各题推荐选项与合理默认方案继续完成实现，不要再次提问：',
    ];
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      lines.push(
        `${i + 1}. 【${q.header}】${q.question}\n   -> 采纳推荐项「${getRecommendedLabel(q)}」`,
      );
    }
    if (outcome.freeformReply) {
      lines.push('', `用户附带说明：${outcome.freeformReply}`);
    }
    return lines.join('\n');
  }

  if (outcome.status === 'timeout_auto_proceed') {
    const lines: string[] = [
      '用户未在限定时间内回复，请直接采纳各题推荐选项与合理默认方案继续完成实现，不要再次提问：',
    ];
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      lines.push(
        `${i + 1}. 【${q.header}】${q.question}\n   -> 采纳推荐项「${getRecommendedLabel(q)}」`,
      );
    }
    return lines.join('\n');
  }

  if (outcome.status === 'timeout_paused') {
    return '等待用户回复超时，任务已暂停等待用户后续回复。';
  }

  return '澄清提问已随任务中止。';
}

class QuestionCoordinator {
  private readonly pendingQuestions = new Map<string, PendingQuestionEntry>();

  getPendingForRun(runId: string): PendingQuestionSnapshot | null {
    for (const entry of this.pendingQuestions.values()) {
      if (entry.runId === runId) {
        return {
          runId: entry.runId,
          questionId: entry.questionId,
          stepIndex: entry.stepIndex,
          callId: entry.callId,
          ...(entry.title ? { title: entry.title } : {}),
          questions: entry.questions.map((q) => ({
            ...q,
            options: q.options.map((opt) => ({ ...opt })),
          })),
          ...(entry.styleDirections && entry.styleDirections.length > 0
            ? { styleDirections: entry.styleDirections }
            : {}),
          expiresAt: entry.expiresAt,
          timeoutAction: entry.timeoutAction,
        };
      }
    }
    return null;
  }

  clearSessionPending(sessionId: string): void {
    for (const [questionId, entry] of Array.from(this.pendingQuestions.entries())) {
      if (entry.sessionId === sessionId) {
        this.pendingQuestions.delete(questionId);
        entry.settle({ status: 'aborted' });
      }
    }
  }

  submitAnswer(
    runId: string,
    questionId: string,
    payload: SubmitQuestionAnswerRequest,
  ): 'ok' | 'not_found' {
    const entry = this.pendingQuestions.get(questionId);
    if (!entry || entry.runId !== runId) {
      return 'not_found';
    }
    this.pendingQuestions.delete(questionId);

    const freeformReply =
      typeof payload.freeformReply === 'string'
        ? payload.freeformReply.trim().slice(0, 1500) || undefined
        : undefined;

    if (payload.action === 'skip') {
      entry.settle({
        status: 'skipped',
        ...(freeformReply ? { freeformReply } : {}),
      });
      return 'ok';
    }

    const answers = normalizeSubmittedQuestionAnswers(entry.questions, payload.answers);
    entry.settle({
      status: 'answered',
      answers,
      ...(freeformReply ? { freeformReply } : {}),
    });
    return 'ok';
  }

  async requestQuestion(params: RequestQuestionParams): Promise<RequestQuestionOutcome> {
    const startedAt = Date.now();
    if (params.signal.aborted) {
      return {
        status: 'aborted',
        questionId: null,
        summary: '澄清提问已随任务中止',
        createdAt: startedAt,
        durationMs: 0,
      };
    }

    const timeoutAction: QuestionTimeoutAction =
      params.timeoutAction === 'pause_wait' ? 'pause_wait' : 'auto_proceed';
    const clampedSec = Math.min(
      MAX_QUESTION_TIMEOUT_SEC,
      Math.max(
        MIN_QUESTION_TIMEOUT_SEC,
        Math.round(params.timeoutSec ?? DEFAULT_QUESTION_TIMEOUT_SEC),
      ),
    );
    const timeoutMs =
      typeof params.timeoutMs === 'number' && Number.isFinite(params.timeoutMs) && params.timeoutMs > 0
        ? Math.round(params.timeoutMs)
        : clampedSec * 1000;
    const displayTimeoutSec = Math.max(1, Math.round(timeoutMs / 1000));

    const questionId = crypto.randomUUID();
    const expiresAt = startedAt + timeoutMs;

    let cleanupAndResolve!: (res: InternalQuestionResolution) => void;
    const pendingPromise = new Promise<InternalQuestionResolution>((resolve) => {
      let settled = false;

      cleanupAndResolve = (res: InternalQuestionResolution) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        params.signal.removeEventListener('abort', onAbort);
        this.pendingQuestions.delete(questionId);
        resolve(res);
      };

      const onAbort = () => {
        cleanupAndResolve({ status: 'aborted' });
      };

      const timer = setTimeout(() => {
        cleanupAndResolve({
          status: timeoutAction === 'pause_wait' ? 'timeout_paused' : 'timeout_auto_proceed',
        });
      }, timeoutMs);

      params.signal.addEventListener('abort', onAbort, { once: true });

      // 先入表再推送 question_required，避免前端收到事件瞬间提交回答或重连轮询 active-run 时竞态漏读
      this.pendingQuestions.set(questionId, {
        questionId,
        runId: params.runId,
        sessionId: params.sessionId,
        stepIndex: params.stepIndex,
        callId: params.callId,
        ...(params.title ? { title: params.title } : {}),
        questions: params.questions,
        ...(params.styleDirections && params.styleDirections.length > 0
          ? { styleDirections: params.styleDirections }
          : {}),
        expiresAt,
        timeoutAction,
        settle: cleanupAndResolve,
      });

      if (params.signal.aborted) {
        onAbort();
      }
    });

    try {
      await params.emit({
        event: 'question_required',
        data: {
          runId: params.runId,
          questionId,
          stepIndex: params.stepIndex,
          callId: params.callId,
          ...(params.title ? { title: params.title } : {}),
          questions: params.questions,
          ...(params.styleDirections && params.styleDirections.length > 0
            ? { styleDirections: params.styleDirections }
            : {}),
          expiresAt,
          timeoutAction,
        },
      });
    } catch (err) {
      cleanupAndResolve({ status: 'aborted' });
      throw err;
    }

    const resolution = await pendingPromise;
    const durationMs = Math.max(0, Date.now() - startedAt);
    const summary = formatQuestionResolutionSummary(
      params.questions,
      resolution.status,
      resolution.answers,
      resolution.freeformReply,
      displayTimeoutSec,
    );

    const compactArgsPreview: Record<string, unknown> = {
      questionId,
      ...(params.title ? { title: truncateText(params.title, 100) } : {}),
      questionCount: params.questions.length,
      questions: params.questions.map((q) => ({
        id: q.id,
        header: truncateText(q.header, 40),
        question: truncateText(q.question, 140),
        selectionMode: q.selectionMode,
      })),
      status: resolution.status,
      timeoutAction,
      ...(resolution.answers && resolution.answers.length > 0
        ? {
            answers: resolution.answers.map((ans) => ({
              questionId: ans.questionId,
              ...(ans.header ? { header: truncateText(ans.header, 40) } : {}),
              selectedLabels: ans.selectedLabels.map((l) => truncateText(l, 60)),
              ...(ans.customText ? { customText: truncateText(ans.customText, 160) } : {}),
            })),
          }
        : {}),
      ...(resolution.freeformReply
        ? { freeformReply: truncateText(resolution.freeformReply, 240) }
        : {}),
    };

    try {
      createGenerationStep(params.db, {
        runId: params.runId,
        stepIndex: params.stepIndex,
        callId: params.callId,
        kind: 'question',
        toolName: 'ask_user_question',
        toolSource: 'builtin',
        argsPreview: compactArgsPreview,
        resultSummary: summary,
        isError: resolution.status === 'aborted',
        durationMs,
      });
    } catch (err) {
      console.warn('[question] 写入澄清提问步骤记录失败:', err instanceof Error ? err.message : err);
    }

    try {
      await params.emit({
        event: 'question_resolved',
        data: {
          runId: params.runId,
          questionId,
          callId: params.callId,
          status: resolution.status,
          summary,
          ...(resolution.answers && resolution.answers.length > 0
            ? { answers: resolution.answers }
            : {}),
        },
      });
    } catch {
      // 忽略客户端已断连时的写流失败
    }

    return {
      status: resolution.status,
      questionId,
      summary,
      ...(resolution.answers ? { answers: resolution.answers } : {}),
      ...(resolution.freeformReply ? { freeformReply: resolution.freeformReply } : {}),
      createdAt: startedAt,
      durationMs,
    };
  }
}

export const questionCoordinator = new QuestionCoordinator();
