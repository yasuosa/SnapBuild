import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  CornerDownLeft,
  Loader2,
  MessageCircleQuestion,
  PauseCircle,
  SkipForward,
  Sparkles,
} from 'lucide-react';
import type {
  AskUserQuestionItem,
  PausedQuestionPayload,
  PendingQuestionSnapshot,
  QuestionAnswerItem,
  QuestionResolutionStatus,
} from '@snapbuild/shared';
import { cn } from '../../lib/cn';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';
import { StyleDirectionCardDeck } from './StyleDirectionCardDeck';

export interface ArchivedQuestionAnswer {
  questionId: string;
  header?: string;
  question?: string;
  selectedLabels: string[];
  customText?: string;
}

export interface UserQuestionCardLiveProps {
  mode: 'live';
  question: PendingQuestionSnapshot;
  submitting: boolean;
  onSubmit: (
    action: 'submit' | 'skip',
    answers?: QuestionAnswerItem[],
    freeformReply?: string,
  ) => Promise<void> | void;
}

export interface UserQuestionCardPausedProps {
  mode: 'paused';
  pausedQuestion: PausedQuestionPayload;
  submitting: boolean;
  onSubmit: (
    action: 'submit' | 'skip',
    answers?: QuestionAnswerItem[],
    userHint?: string,
  ) => Promise<void> | void;
}

export interface UserQuestionCardArchivedProps {
  mode: 'archived';
  title?: string;
  status?: QuestionResolutionStatus;
  summary?: string;
  questions?: AskUserQuestionItem[];
  answers?: ArchivedQuestionAnswer[];
  freeformReply?: string;
  defaultExpanded?: boolean;
}

export type UserQuestionCardProps =
  | UserQuestionCardLiveProps
  | UserQuestionCardPausedProps
  | UserQuestionCardArchivedProps;

interface QuestionDraftEntry {
  selectedLabels: string[];
  customSelected: boolean;
  customText: string;
}

function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe >= 60) {
    const mins = Math.floor(safe / 60);
    const secs = safe % 60;
    return `${mins}:${String(secs).padStart(2, '0')}`;
  }
  return `${safe}s`;
}

function pickRecommendedLabel(item: AskUserQuestionItem): string | null {
  if (!item.options || item.options.length === 0) return null;
  const recommended = item.options.find((opt) => opt.recommended);
  return recommended?.label ?? item.options[0]?.label ?? null;
}

function isDraftAnswered(entry: QuestionDraftEntry | undefined): boolean {
  if (!entry) return false;
  if (entry.selectedLabels.length > 0) return true;
  if (entry.customSelected && entry.customText.trim().length > 0) return true;
  return false;
}

export function QuestionAnswerDetailList({
  questions,
  answers,
  freeformReply,
  summary,
}: {
  questions?: AskUserQuestionItem[];
  answers?: ArchivedQuestionAnswer[];
  freeformReply?: string;
  summary?: string;
}) {
  const questionById = useMemo(() => {
    const map = new Map<string, AskUserQuestionItem>();
    for (const q of questions ?? []) {
      map.set(q.id, q);
    }
    return map;
  }, [questions]);

  const answerById = useMemo(() => {
    const map = new Map<string, ArchivedQuestionAnswer>();
    for (const a of answers ?? []) {
      map.set(a.questionId, a);
    }
    return map;
  }, [answers]);

  const rows = useMemo(() => {
    if (questions && questions.length > 0) {
      return questions.map((q, idx) => {
        const ans = answerById.get(q.id);
        return {
          key: q.id || `q-${idx}`,
          header: ans?.header || q.header || `问题 ${idx + 1}`,
          question: q.question,
          selectedLabels: ans?.selectedLabels ?? [],
          customText: ans?.customText,
        };
      });
    }
    if (answers && answers.length > 0) {
      return answers.map((ans, idx) => {
        const matched = questionById.get(ans.questionId);
        return {
          key: ans.questionId || `a-${idx}`,
          header: ans.header || matched?.header || `问题 ${idx + 1}`,
          question: ans.question || matched?.question,
          selectedLabels: ans.selectedLabels ?? [],
          customText: ans.customText,
        };
      });
    }
    return [];
  }, [questions, answers, answerById, questionById]);

  const hasStructured = rows.length > 0 || Boolean(freeformReply?.trim());

  if (!hasStructured) {
    if (!summary?.trim()) return null;
    return (
      <div className="rounded bg-[var(--bg-canvas)] px-2.5 py-2 text-[11.5px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-words">
        {summary}
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      {rows.map((row) => {
        const hasChoice = row.selectedLabels.length > 0 || Boolean(row.customText?.trim());
        return (
          <div
            key={row.key}
            className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[11.5px]"
          >
            <div className="flex flex-wrap items-baseline gap-1.5">
              <span className="font-medium text-[var(--text-primary)]">{row.header}</span>
              {row.question && (
                <span className="text-[11px] text-[var(--text-muted)] break-words">
                  {row.question}
                </span>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {row.selectedLabels.map((label) => (
                <span
                  key={label}
                  className="inline-flex items-center gap-1 rounded border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--status-success)]"
                >
                  <Check className="h-2.5 w-2.5 shrink-0" />
                  <span className="break-words">{label}</span>
                </span>
              ))}
              {row.customText?.trim() && (() => {
                const rawCustom = row.customText.trim();
                let labelText = `补充：${rawCustom}`;
                if (rawCustom.startsWith('{') && rawCustom.endsWith('}')) {
                  try {
                    const parsed = JSON.parse(rawCustom) as {
                      themeMode?: string;
                      primaryColor?: string;
                      note?: string;
                    };
                    const parts: string[] = [];
                    if (parsed.themeMode === 'dark') parts.push('暗色');
                    else if (parsed.themeMode === 'light') parts.push('浅色');
                    if (parsed.primaryColor) parts.push(`主色 ${parsed.primaryColor}`);
                    if (parsed.note) parts.push(parsed.note);
                    if (parts.length > 0) labelText = parts.join(' · ');
                  } catch {
                    // ignore
                  }
                }
                return (
                  <span className="inline-flex items-center rounded border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10.5px] text-[var(--accent-focus)] break-words">
                    {labelText}
                  </span>
                );
              })()}
              {!hasChoice && (
                <span className="text-[10.5px] text-[var(--text-muted)]">按推荐方案处理</span>
              )}
            </div>
          </div>
        );
      })}

      {freeformReply?.trim() && (
        <div className="rounded-md border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)]/50 px-2.5 py-1.5 text-[11.5px] text-[var(--text-primary)]">
          <span className="mr-1.5 font-medium text-[var(--accent-focus)]">直接补充回复：</span>
          <span className="whitespace-pre-wrap break-words">{freeformReply.trim()}</span>
        </div>
      )}
    </div>
  );
}

export interface QuestionSummaryBadgeProps {
  title?: string;
  status?: QuestionResolutionStatus;
  summary?: string;
  questions?: AskUserQuestionItem[];
  answers?: ArchivedQuestionAnswer[];
  freeformReply?: string;
  defaultExpanded?: boolean;
  className?: string;
}

export function QuestionSummaryBadge({
  title,
  status = 'answered',
  summary,
  questions,
  answers,
  freeformReply,
  defaultExpanded = false,
  className,
}: QuestionSummaryBadgeProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  const count = Math.max(answers?.length ?? 0, questions?.length ?? 0);
  const compactSummary = useMemo(() => {
    if (summary?.trim()) {
      const firstLine = summary.trim().split('\n')[0] ?? '';
      return firstLine.length > 72 ? `${firstLine.slice(0, 72)}…` : firstLine;
    }
    if (freeformReply?.trim()) {
      const clean = freeformReply.trim();
      return clean.length > 64 ? `${clean.slice(0, 64)}…` : clean;
    }
    if (answers && answers.length > 0) {
      const parts = answers
        .map((item) => {
          const val = [
            ...item.selectedLabels,
            ...(item.customText?.trim() ? [item.customText.trim()] : []),
          ].join('、');
          if (!val) return '';
          return item.header ? `${item.header}：${val}` : val;
        })
        .filter(Boolean);
      if (parts.length > 0) {
        const joined = parts.join(' · ');
        return joined.length > 72 ? `${joined.slice(0, 72)}…` : joined;
      }
    }
    return title?.trim() || '';
  }, [summary, freeformReply, answers, title]);

  const headline = useMemo(() => {
    switch (status) {
      case 'skipped':
        return '已跳过提问 · 按推荐方案继续';
      case 'timeout_auto_proceed':
        return '回答超时 · 已按推荐方案继续';
      case 'timeout_paused':
        return '等待回答超时 · 已暂停保留';
      case 'aborted':
        return '提问已随任务中止';
      default:
        return count > 0 ? `已确认 ${count} 项需求细节` : '已确认需求细节';
    }
  }, [status, count]);

  const hasDetails = Boolean(
    (questions && questions.length > 0) ||
      (answers && answers.length > 0) ||
      freeformReply?.trim() ||
      summary?.trim(),
  );

  const isSuccess = status === 'answered';
  const isWarning =
    status === 'skipped' || status === 'timeout_auto_proceed' || status === 'timeout_paused';

  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]',
        className,
      )}
    >
      <button
        type="button"
        disabled={!hasDetails}
        onClick={() => hasDetails && setExpanded((prev) => !prev)}
        className={cn(
          'flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[12px] transition-colors',
          hasDetails && 'cursor-pointer hover:bg-[var(--bg-hover)]/60',
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          {isSuccess ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
          ) : isWarning ? (
            <MessageCircleQuestion className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
          ) : (
            <MessageCircleQuestion className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          )}
          <span className="truncate font-medium text-[var(--text-primary)]">{headline}</span>
          {compactSummary && !headline.includes(compactSummary) && (
            <span className="hidden sm:inline truncate text-[11.5px] text-[var(--text-muted)]">
              · {compactSummary}
            </span>
          )}
        </div>

        {hasDetails && (
          <span className="shrink-0 text-[var(--text-muted)]">
            {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </span>
        )}
      </button>

      {expanded && hasDetails && (
        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 px-3 py-2.5">
          <QuestionAnswerDetailList
            questions={questions}
            answers={answers}
            freeformReply={freeformReply}
            summary={summary}
          />
        </div>
      )}
    </div>
  );
}

interface InteractiveQuestionCardProps {
  mode: 'live' | 'paused';
  questionId: string;
  title?: string;
  questions: AskUserQuestionItem[];
  expiresAt?: number;
  timeoutAction?: PendingQuestionSnapshot['timeoutAction'];
  submitting: boolean;
  onSubmit: (action: 'submit' | 'skip', answers?: QuestionAnswerItem[]) => Promise<void> | void;
}

function InteractiveQuestionCard({
  mode,
  questionId,
  title,
  questions,
  expiresAt,
  timeoutAction,
  submitting,
  onSubmit,
}: InteractiveQuestionCardProps) {
  const isLive = mode === 'live';
  const [activeIndex, setActiveIndex] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, QuestionDraftEntry>>({});
  const [activeAction, setActiveAction] = useState<'submit' | 'skip' | null>(null);
  const [remainingSec, setRemainingSec] = useState<number>(() =>
    isLive && expiresAt ? Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)) : 0,
  );
  const customInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setActiveIndex(0);
    setDrafts({});
    setActiveAction(null);
  }, [questionId]);

  useEffect(() => {
    if (!isLive || !expiresAt) {
      setRemainingSec(0);
      return;
    }
    const update = () => {
      setRemainingSec(Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)));
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [isLive, expiresAt]);

  const safeQuestions = questions.length > 0 ? questions : [];
  const clampedIndex = Math.min(activeIndex, Math.max(0, safeQuestions.length - 1));
  const currentQuestion = safeQuestions[clampedIndex] ?? null;
  const currentDraft: QuestionDraftEntry = currentQuestion
    ? (drafts[currentQuestion.id] ?? { selectedLabels: [], customSelected: false, customText: '' })
    : { selectedLabels: [], customSelected: false, customText: '' };

  const answeredCount = useMemo(
    () => safeQuestions.filter((q) => isDraftAnswered(drafts[q.id])).length,
    [safeQuestions, drafts],
  );
  const unansweredCount = Math.max(0, safeQuestions.length - answeredCount);

  const isExpired = isLive && Boolean(expiresAt) && remainingSec <= 0;
  const isUrgent = isLive && remainingSec > 0 && remainingSec <= 60;
  const isDisabled = submitting || isExpired;

  const updateDraft = (
    qId: string,
    updater: (prev: QuestionDraftEntry) => QuestionDraftEntry,
  ) => {
    setDrafts((prev) => {
      const current = prev[qId] ?? { selectedLabels: [], customSelected: false, customText: '' };
      return {
        ...prev,
        [qId]: updater(current),
      };
    });
  };

  const handleToggleOption = (item: AskUserQuestionItem, label: string) => {
    if (isDisabled) return;
    updateDraft(item.id, (prev) => {
      if (item.selectionMode === 'single') {
        return {
          ...prev,
          selectedLabels: [label],
          customSelected: false,
        };
      }
      const exists = prev.selectedLabels.includes(label);
      return {
        ...prev,
        selectedLabels: exists
          ? prev.selectedLabels.filter((l) => l !== label)
          : [...prev.selectedLabels, label],
      };
    });
  };

  const handleToggleCustom = (item: AskUserQuestionItem) => {
    if (isDisabled) return;
    const willSelect = item.selectionMode === 'single' ? true : !currentDraft.customSelected;
    updateDraft(item.id, (prev) => {
      if (item.selectionMode === 'single') {
        return {
          ...prev,
          selectedLabels: [],
          customSelected: true,
        };
      }
      return {
        ...prev,
        customSelected: !prev.customSelected,
      };
    });
    if (willSelect) {
      requestAnimationFrame(() => {
        customInputRef.current?.focus();
      });
    }
  };

  const buildSubmittedAnswers = (): QuestionAnswerItem[] => {
    const out: QuestionAnswerItem[] = [];
    for (const q of safeQuestions) {
      const entry = drafts[q.id];
      const trimmedCustom = entry?.customSelected ? entry.customText.trim() : '';
      const selected = entry?.selectedLabels ?? [];

      if (selected.length > 0 || trimmedCustom) {
        out.push({
          questionId: q.id,
          selectedLabels: [...selected],
          ...(trimmedCustom ? { customText: trimmedCustom } : {}),
        });
      } else {
        // 未作答题目按推荐项（或首个选项）自动补齐，与提示文案保持严格一致
        const recommendedLabel = pickRecommendedLabel(q);
        if (recommendedLabel) {
          out.push({
            questionId: q.id,
            selectedLabels: [recommendedLabel],
          });
        }
      }
    }
    return out;
  };

  const handleAction = async (action: 'submit' | 'skip') => {
    if (isDisabled) return;
    setActiveAction(action);
    try {
      const answers = action === 'submit' ? buildSubmittedAnswers() : undefined;
      await onSubmit(action, answers);
    } finally {
      setActiveAction(null);
    }
  };

  const timeoutPolicyText =
    timeoutAction === 'pause_wait' ? '超时暂停保留' : '超时按推荐继续';

  return (
    <div
      role="region"
      aria-label={isLive ? 'Agent 需求澄清提问' : '已暂停的需求澄清提问'}
      className={cn(
        'mt-2.5 mb-2.5 overflow-hidden rounded-xl border bg-[var(--bg-canvas)] shadow-xs',
        isLive
          ? isUrgent
            ? 'border-[var(--status-warning)]/60'
            : 'border-[var(--accent-focus)]/45'
          : 'border-[var(--status-warning)]/50',
      )}
    >
      {/* 顶栏：图标 + 标题 + 题数徽标 + 右侧倒计时/暂停态提示 */}
      <div
        className={cn(
          'flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2',
          isLive
            ? 'border-[var(--border-subtle)] bg-[var(--accent-soft)]/35'
            : 'border-[var(--status-warning)]/25 bg-[var(--status-warning-soft)]/50',
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span
            className={cn(
              'flex h-5 w-5 shrink-0 items-center justify-center rounded-md',
              isLive
                ? 'bg-[var(--accent-soft)] text-[var(--accent-focus)]'
                : 'bg-[var(--status-warning-soft)] text-[var(--status-warning)]',
            )}
          >
            {isLive ? (
              <MessageCircleQuestion className="h-3.5 w-3.5" />
            ) : (
              <PauseCircle className="h-3.5 w-3.5" />
            )}
          </span>

          <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
            {title?.trim() || (isLive ? '需要确认几个细节' : '等待回答')}
          </span>

          {safeQuestions.length > 0 && (
            <span className="inline-flex shrink-0 items-center rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono tabular-nums text-[10px] font-medium leading-none text-[var(--text-secondary)]">
              {safeQuestions.length > 1
                ? `${answeredCount}/${safeQuestions.length} 题`
                : '1 题'}
            </span>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {isLive ? (
            <>
              <span className="text-[10.5px] text-[var(--text-muted)]">{timeoutPolicyText}</span>
              {expiresAt !== undefined && (
                <span
                  className={cn(
                    'inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono tabular-nums text-[10.5px] font-medium',
                    isExpired
                      ? 'border border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)] text-[var(--status-warning)]'
                      : isUrgent
                        ? 'border border-[var(--status-warning)]/45 bg-[var(--status-warning-soft)] text-[var(--status-warning)]'
                        : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]',
                  )}
                >
                  <Clock className="h-3 w-3" />
                  <span>{isExpired ? '已超时' : formatCountdown(remainingSec)}</span>
                </span>
              )}
            </>
          ) : (
            <span className="inline-flex items-center gap-1 rounded border border-[var(--status-warning)]/35 bg-[var(--bg-surface)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-warning)]">
              <PauseCircle className="h-3 w-3 shrink-0" />
              <span>等待回答（已暂停 · 不消耗额度）</span>
            </span>
          )}
        </div>
      </div>

      {/* 多题横向步进胶囊栏（2 题及以上显示，适配 375px 移动端横向滑动） */}
      {safeQuestions.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 px-3 py-2">
          {safeQuestions.map((q, idx) => {
            const active = idx === clampedIndex;
            const answered = isDraftAnswered(drafts[q.id]);
            return (
              <button
                key={q.id || idx}
                type="button"
                disabled={isDisabled}
                onClick={() => setActiveIndex(idx)}
                className={cn(
                  'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] transition-colors cursor-pointer disabled:opacity-50',
                  active
                    ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)] font-semibold text-[var(--accent-focus)]'
                    : answered
                      ? 'border-[var(--status-success)]/35 bg-[var(--status-success-soft)]/60 font-medium text-[var(--text-primary)] hover:border-[var(--status-success)]/55'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                )}
              >
                <span className="font-mono tabular-nums text-[10.5px] opacity-80">{idx + 1}.</span>
                <span className="max-w-[140px] truncate">{q.header || `问题 ${idx + 1}`}</span>
                {answered && (
                  <Check className="h-3 w-3 shrink-0 text-[var(--status-success)]" />
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* 当前聚焦题干与大热区选项列表 */}
      {currentQuestion && (
        <div className="space-y-2.5 p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1 text-[13px] font-medium leading-relaxed text-[var(--text-primary)]">
              {currentQuestion.question}
            </div>
            <span className="mt-0.5 shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium leading-none text-[var(--text-muted)]">
              {currentQuestion.selectionMode === 'multi' ? '可多选' : '单选'}
            </span>
          </div>

          <div
            role={currentQuestion.selectionMode === 'multi' ? 'group' : 'radiogroup'}
            aria-label={currentQuestion.question}
            className="space-y-1.5"
          >
            {currentQuestion.options.map((opt, optIdx) => {
              const selected = currentDraft.selectedLabels.includes(opt.label);
              const isMulti = currentQuestion.selectionMode === 'multi';
              return (
                <button
                  key={`${currentQuestion.id}-opt-${optIdx}-${opt.label}`}
                  type="button"
                  role={isMulti ? 'checkbox' : 'radio'}
                  aria-checked={selected}
                  disabled={isDisabled}
                  onClick={() => handleToggleOption(currentQuestion, opt.label)}
                  className={cn(
                    'flex min-h-[42px] w-full items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-55',
                    selected
                      ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)]/60 shadow-2xs'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]/50',
                  )}
                >
                  {/* 单选圆点 / 多选方框 */}
                  <span
                    className={cn(
                      'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center border transition-colors',
                      isMulti ? 'rounded-[4px]' : 'rounded-full',
                      selected
                        ? 'border-[var(--accent-focus)] bg-[var(--accent-focus)] text-white'
                        : 'border-[var(--border-strong)] bg-[var(--bg-canvas)]',
                    )}
                  >
                    {selected &&
                      (isMulti ? (
                        <Check className="h-2.5 w-2.5 stroke-[3]" />
                      ) : (
                        <span className="h-1.5 w-1.5 rounded-full bg-white" />
                      ))}
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-[12.5px] font-medium leading-snug text-[var(--text-primary)] break-words">
                        {opt.label}
                      </span>
                      {opt.recommended && (
                        <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium leading-none text-[var(--accent-focus)]">
                          <Sparkles className="h-2.5 w-2.5" />
                          <span>推荐</span>
                        </span>
                      )}
                    </div>
                    {opt.description && (
                      <p className="mt-0.5 text-[11.5px] leading-snug text-[var(--text-muted)] break-words">
                        {opt.description}
                      </p>
                    )}
                  </div>
                </button>
              );
            })}

            {/* 固定末尾「其他（自定义填写）」行 */}
            {currentQuestion.allowCustomText !== false && (
              <div
                className={cn(
                  'rounded-lg border transition-all',
                  currentDraft.customSelected
                    ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)]/45 shadow-2xs'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-default)]',
                )}
              >
                <button
                  type="button"
                  role={currentQuestion.selectionMode === 'multi' ? 'checkbox' : 'radio'}
                  aria-checked={currentDraft.customSelected}
                  disabled={isDisabled}
                  onClick={() => handleToggleCustom(currentQuestion)}
                  className="flex min-h-[42px] w-full items-center gap-2.5 px-3 py-2 text-left cursor-pointer disabled:cursor-not-allowed disabled:opacity-55"
                >
                  <span
                    className={cn(
                      'flex h-4 w-4 shrink-0 items-center justify-center border transition-colors',
                      currentQuestion.selectionMode === 'multi' ? 'rounded-[4px]' : 'rounded-full',
                      currentDraft.customSelected
                        ? 'border-[var(--accent-focus)] bg-[var(--accent-focus)] text-white'
                        : 'border-[var(--border-strong)] bg-[var(--bg-canvas)]',
                    )}
                  >
                    {currentDraft.customSelected &&
                      (currentQuestion.selectionMode === 'multi' ? (
                        <Check className="h-2.5 w-2.5 stroke-[3]" />
                      ) : (
                        <span className="h-1.5 w-1.5 rounded-full bg-white" />
                      ))}
                  </span>
                  <span className="text-[12.5px] font-medium text-[var(--text-secondary)]">
                    其他（自定义填写）
                  </span>
                </button>

                {currentDraft.customSelected && (
                  <div className="px-3 pb-2.5 pt-0.5">
                    <input
                      ref={customInputRef}
                      type="text"
                      disabled={isDisabled}
                      value={currentDraft.customText}
                      onChange={(e) => {
                        const val = e.target.value;
                        updateDraft(currentQuestion.id, (prev) => ({
                          ...prev,
                          customSelected: true,
                          customText: val,
                        }));
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          if (clampedIndex < safeQuestions.length - 1) {
                            setActiveIndex(clampedIndex + 1);
                          } else {
                            void handleAction('submit');
                          }
                        }
                      }}
                      placeholder="输入你的偏好或具体要求…"
                      className="h-9 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[16px] sm:text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none disabled:opacity-50"
                    />
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 未全选时的温和说明 */}
          {unansweredCount > 0 && !isExpired && (
            <p className="text-[11px] leading-snug text-[var(--text-muted)]">
              {answeredCount === 0
                ? '直接提交将自动按各题推荐方案继续，也可以先点选你的偏好'
                : `还有 ${unansweredCount} 题未选，提交时未选题将自动按推荐项处理`}
            </p>
          )}
        </div>
      )}

      {/* 底部操作栏：多题切换 + 跳过 + 提交并继续 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-3 py-2">
        <div className="flex items-center gap-1.5">
          {safeQuestions.length > 1 && (
            <>
              <button
                type="button"
                disabled={isDisabled || clampedIndex <= 0}
                onClick={() => setActiveIndex((prev) => Math.max(0, prev - 1))}
                className="inline-flex h-8 items-center gap-0.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>上一题</span>
              </button>
              <button
                type="button"
                disabled={isDisabled || clampedIndex >= safeQuestions.length - 1}
                onClick={() =>
                  setActiveIndex((prev) => Math.min(safeQuestions.length - 1, prev + 1))
                }
                className="inline-flex h-8 items-center gap-0.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <span>下一题</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>

        <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            disabled={isDisabled}
            onClick={() => void handleAction('skip')}
            className="inline-flex h-8 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            {submitting && activeAction === 'skip' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <SkipForward className="h-3.5 w-3.5" />
            )}
            <span>{isLive ? '跳过，按推荐方案继续' : '按推荐方案继续'}</span>
          </button>

          <button
            type="button"
            disabled={isDisabled}
            onClick={() => void handleAction('submit')}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-3 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            {submitting && activeAction === 'submit' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <CornerDownLeft className="h-3.5 w-3.5" />
            )}
            <span>{isLive ? '提交并继续' : '提交并继续执行'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export function UserQuestionCard(props: UserQuestionCardProps) {
  const skipStylePreview = useWorkspaceStore((s) => s.skipStylePreview);
  const setSkipStylePreview = useWorkspaceStore((s) => s.setSkipStylePreview);

  if (props.mode === 'archived') {
    return (
      <QuestionSummaryBadge
        title={props.title}
        status={props.status}
        summary={props.summary}
        questions={props.questions}
        answers={props.answers}
        freeformReply={props.freeformReply}
        defaultExpanded={props.defaultExpanded}
      />
    );
  }

  if (props.mode === 'paused') {
    if (
      props.pausedQuestion.styleDirections &&
      props.pausedQuestion.styleDirections.length > 0
    ) {
      return (
        <StyleDirectionCardDeck
          title={props.pausedQuestion.title}
          options={props.pausedQuestion.styleDirections}
          isPaused
          submitting={props.submitting}
          skipPreference={skipStylePreview}
          onChangeSkipPreference={setSkipStylePreview}
          onSubmit={(action, answers, freeformReply) =>
            props.onSubmit(action, answers, freeformReply)
          }
        />
      );
    }
    return (
      <InteractiveQuestionCard
        mode="paused"
        questionId={props.pausedQuestion.questionId}
        title={props.pausedQuestion.title}
        questions={props.pausedQuestion.questions}
        submitting={props.submitting}
        onSubmit={(action, answers) => props.onSubmit(action, answers)}
      />
    );
  }

  if (props.question.styleDirections && props.question.styleDirections.length > 0) {
    return (
      <StyleDirectionCardDeck
        title={props.question.title}
        options={props.question.styleDirections}
        expiresAt={props.question.expiresAt}
        submitting={props.submitting}
        skipPreference={skipStylePreview}
        onChangeSkipPreference={setSkipStylePreview}
        onSubmit={(action, answers, freeformReply) =>
          props.onSubmit(action, answers, freeformReply)
        }
      />
    );
  }

  return (
    <InteractiveQuestionCard
      mode="live"
      questionId={props.question.questionId}
      title={props.question.title}
      questions={props.question.questions}
      expiresAt={props.question.expiresAt}
      timeoutAction={props.question.timeoutAction}
      submitting={props.submitting}
      onSubmit={(action, answers) => props.onSubmit(action, answers)}
    />
  );
}
