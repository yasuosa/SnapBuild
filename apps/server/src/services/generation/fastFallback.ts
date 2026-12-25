import type { DatabaseSync } from 'node:sqlite';
import type {
  AgentStopReason,
  BackendStack,
  FrontendStack,
  GenerateRequest,
  GenerateSSEEvent,
  GenerationRunStatus,
  Message,
  MessageRole,
  Session,
  SkillItem,
  TokenUsage,
  Version,
  VersionFile,
  VisualInspectAnchor,
} from '@snapbuild/shared';
import { createAiVersionAtomic, updateMessageStatus } from '../../db/repositories.js';
import type {
  LLMAttachmentImage,
  LLMAttachmentTextFile,
  LLMGenerateRequest,
  LLMSessionImageAsset,
} from '../../llm/plugin.js';
import type { ResolvedProviderRuntime } from '../../llm/registry.js';
import { buildLLMMessages, buildSystemPrompt } from '../../llm/prompts.js';
import { sanitizeFilePath } from '../../security/pathSanitizer.js';
import { AppError } from '../../utils/httpError.js';
import { ProtocolStreamParser } from '../protocolParser.js';
import {
  addTokenUsage,
  buildAutoSessionTitle,
  ensureFollowUpSuggestions,
  extractAndStripInlineSuggestions,
  isLikelyConversationalOnlyPrompt,
  resolveEntryFile,
  serializeSuggestionsComment,
} from './promptHelpers.js';

export interface FastFallbackParams {
  db: DatabaseSync;
  runId: string;
  session: Session;
  assistantMessage: Message;
  runtime: ResolvedProviderRuntime;
  providerId: string;
  model: string;
  isByok: boolean;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  defaultEntry: string;
  stackChanged: boolean;
  shouldAutoTitle: boolean;
  baseVersion: Version | null;
  baseFiles: VersionFile[];
  explicitSkills: SkillItem[];
  historyForLlm: Array<{ role: MessageRole; content: string; hasResultVersion: boolean }>;
  contextSummaryText: string;
  inspectAnchors: VisualInspectAnchor[];
  mentionedFiles: string[];
  approvedPlanText?: string;
  attachmentsPayload?: {
    images: LLMAttachmentImage[];
    imageAssets: LLMSessionImageAsset[];
    textFiles: LLMAttachmentTextFile[];
  };
  request: GenerateRequest;
  abortController: AbortController;
  mergedUsage: TokenUsage;
  getHasUsage: () => boolean;
  markHasUsage: () => void;
  incrementTotalSteps: () => void;
  setActiveParser: (parser: ProtocolStreamParser) => void;
  emit: (event: GenerateSSEEvent) => Promise<void> | void;
  enqueueEvent: (event: GenerateSSEEvent) => void;
  flushEventQueue: () => Promise<void>;
  emitAbortedEvent: () => Promise<void>;
  finalizeRunRecord: (
    status: Exclude<GenerationRunStatus, 'running'>,
    extra?: {
      resultVersionId?: string | null;
      stopReason?: AgentStopReason;
      continuationCount?: number;
      checkpointJson?: string | null;
      errorCode?: string | null;
      errorMessage?: string | null;
    },
  ) => number;
}

/**
 * Fast 模式及工具调用降级执行器（M1 XML 协议流 + 自动续追纠偏）。
 */
export async function executeFastFallbackPipeline(params: FastFallbackParams): Promise<void> {
  const {
    db,
    runId,
    session,
    assistantMessage,
    runtime,
    providerId,
    model,
    isByok,
    frontendStack,
    backendStack,
    defaultEntry,
    stackChanged,
    shouldAutoTitle,
    baseVersion,
    baseFiles,
    explicitSkills,
    historyForLlm,
    contextSummaryText,
    inspectAnchors,
    mentionedFiles,
    approvedPlanText,
    attachmentsPayload,
    request,
    abortController,
    mergedUsage,
    getHasUsage,
    markHasUsage,
    incrementTotalSteps,
    setActiveParser,
    emit,
    enqueueEvent,
    flushEventQueue,
    emitAbortedEvent,
    finalizeRunRecord,
  } = params;

  const systemPrompt = buildSystemPrompt(frontendStack, backendStack, explicitSkills);
  const llmMessages = buildLLMMessages({
    userPrompt: request.prompt,
    baseFiles: baseFiles.map((f) => ({
      path: f.path,
      content: f.content,
      language: f.language,
    })),
    history: historyForLlm,
    contextSummary: contextSummaryText || undefined,
    inspectAnchors,
    mentionedFiles,
    approvedPlanText,
    attachments: attachmentsPayload,
    errorContext: request.errorContext,
  });

  const runStreamPass = async (
    passMessages: LLMGenerateRequest['messages'],
    emitExplanationText: boolean,
  ) => {
    incrementTotalSteps();
    const passParser = new ProtocolStreamParser(defaultEntry, {
      onTextDelta: emitExplanationText
        ? (delta) => enqueueEvent({ event: 'text_delta', data: { delta } })
        : undefined,
      onFileStart: (path, action) =>
        enqueueEvent({ event: 'file_start', data: { path, action } }),
      onFileDelta: (path, delta) =>
        enqueueEvent({ event: 'file_delta', data: { path, delta } }),
      onFileEnd: (path) => enqueueEvent({ event: 'file_end', data: { path } }),
    });
    setActiveParser(passParser);

    const stream = runtime.plugin.streamGenerate({
      systemPrompt,
      messages: passMessages,
      model,
      config: runtime.config,
      secrets: runtime.secrets,
      signal: abortController.signal,
      context: {
        sessionId: session.id,
        userPrompt: request.prompt,
        frontendStack,
        backendStack,
        baseFiles: baseFiles.map((f) => ({
          path: f.path,
          content: f.content,
          language: f.language,
        })),
        history: historyForLlm,
        attachments: attachmentsPayload,
        errorContext: request.errorContext,
      },
    });

    for await (const chunk of stream) {
      if (abortController.signal.aborted) {
        break;
      }
      if (chunk.type === 'reasoning_delta' && chunk.text) {
        enqueueEvent({ event: 'reasoning_delta', data: { delta: chunk.text } });
      } else if (chunk.type === 'text_delta' && chunk.text) {
        passParser.push(chunk.text);
      } else if (chunk.type === 'usage' && chunk.usage) {
        if (addTokenUsage(mergedUsage, chunk.usage)) {
          markHasUsage();
        }
      }
    }

    await flushEventQueue();
    return passParser;
  };

  const firstParser = await runStreamPass(llmMessages, true);

  if (abortController.signal.aborted) {
    const tokenUsage: TokenUsage | null = getHasUsage() ? mergedUsage : null;
    const content = firstParser.getExplanationText() || '生成已中止';
    updateMessageStatus(db, assistantMessage.id, {
      content,
      status: 'aborted',
      errorMessage: '用户中止了本次生成',
      tokenUsage,
    });
    finalizeRunRecord('aborted', {
      stopReason: 'aborted',
      errorCode: 'ABORTED',
      errorMessage: '用户中止了本次生成',
    });
    await emitAbortedEvent();
    return;
  }

  let parsed = firstParser.finish();
  await flushEventQueue();

  // 自动纠偏兜底：若模型仅回复了口头修改说明却输出 0 个代码文件，无缝续追 1 次要求立刻按 XML 协议输出代码；
  // 纯寒暄/平台咨询且已有自然语言回复时放行，不强行要求写代码。
  const isPureConversationalTurn =
    isLikelyConversationalOnlyPrompt(request.prompt) &&
    !attachmentsPayload &&
    inspectAnchors.length === 0 &&
    mentionedFiles.length === 0 &&
    !approvedPlanText &&
    !request.errorContext;
  if (
    parsed.fileOps.length === 0 &&
    !abortController.signal.aborted &&
    !(isPureConversationalTurn && parsed.explanationText.trim().length > 0)
  ) {
    const firstExplanation = parsed.explanationText;
    const followUpMessages: LLMGenerateRequest['messages'] = [
      ...llmMessages,
      {
        role: 'assistant',
        content: firstExplanation || '好的，我将按要求补充实现。',
      },
      {
        role: 'user',
        content:
          '你刚才仅回复了文字说明，尚未输出任何 <snap_artifact> 代码文件。请立刻按 XML 协议输出完整的 <snap_artifact> 和 <snap_file path="..." action="upsert"> 源码以完成上述需求，不要重复文字说明。',
      },
    ];

    const retryParser = await runStreamPass(followUpMessages, !firstExplanation);

    if (abortController.signal.aborted) {
      const tokenUsage: TokenUsage | null = getHasUsage() ? mergedUsage : null;
      updateMessageStatus(db, assistantMessage.id, {
        content: firstExplanation || retryParser.getExplanationText() || '生成已中止',
        status: 'aborted',
        errorMessage: '用户中止了本次生成',
        tokenUsage,
      });
      finalizeRunRecord('aborted', {
        stopReason: 'aborted',
        errorCode: 'ABORTED',
        errorMessage: '用户中止了本次生成',
      });
      await emitAbortedEvent();
      return;
    }

    const retryParsed = retryParser.finish();
    await flushEventQueue();

    if (retryParsed.fileOps.length > 0) {
      parsed = {
        ...retryParsed,
        explanationText: firstExplanation || retryParsed.explanationText,
      };
    }
  }

  const tokenUsage: TokenUsage | null = getHasUsage() ? mergedUsage : null;

  if (parsed.fileOps.length === 0) {
    updateMessageStatus(db, assistantMessage.id, {
      content: parsed.explanationText || '模型已完成回复（本次未包含代码文件变更）。',
      status: 'completed',
      tokenUsage,
    });
    const durationMs = finalizeRunRecord('completed', {
      resultVersionId: null,
      stopReason: 'completed',
      continuationCount: 0,
    });
    await emit({
      event: 'done',
      data: {
        messageId: assistantMessage.id,
        versionId: null,
        usage: tokenUsage,
        runId,
        durationMs,
        isByok,
        stopReason: 'completed',
        continuationCount: 0,
        canContinue: false,
        checkpointSummary: null,
      },
    });
    return;
  }

  const hasUpsert = parsed.fileOps.some((op) => op.action === 'upsert');
  const mergedMap = new Map<string, string>();
  if (!stackChanged || !hasUpsert) {
    for (const file of baseFiles) {
      mergedMap.set(file.path, file.content);
    }
  }

  for (const op of parsed.fileOps) {
    const cleanPath = sanitizeFilePath(op.path);
    if (op.action === 'delete') {
      mergedMap.delete(cleanPath);
    } else {
      mergedMap.set(cleanPath, op.content);
    }
  }

  const mergedFiles = Array.from(mergedMap.entries()).map(([path, content]) => ({
    path,
    content,
  }));

  if (mergedFiles.length === 0) {
    throw new AppError(400, 'EMPTY_RESULT_FILES', '文件变更合并后为空，未创建新版本');
  }

  const entryFile = resolveEntryFile(
    parsed.artifactMeta.entry,
    frontendStack,
    backendStack,
    baseVersion,
    mergedFiles,
  );

  const {
    cleanedText: cleanedExplanation,
    suggestions: parsedSuggestions,
  } = extractAndStripInlineSuggestions(parsed.explanationText || '');
  const versionTitle =
    parsed.artifactMeta.title ||
    (shouldAutoTitle ? buildAutoSessionTitle(request.prompt) : session.title);
  const versionSummary =
    parsed.artifactMeta.summary ||
    (cleanedExplanation
      ? cleanedExplanation.split('\n')[0].slice(0, 80)
      : '基于需求生成的版本');
  const followUpSuggestions = ensureFollowUpSuggestions(parsedSuggestions, {
    prompt: request.prompt,
    title: versionTitle,
    files: mergedFiles,
    backendStack,
  });
  const baseAssistantContent =
    cleanedExplanation ||
    `已生成新版本「${versionTitle}」，共更新 ${parsed.fileOps.length} 个文件。`;
  const suggestionsComment = serializeSuggestionsComment(followUpSuggestions);
  const assistantContent = suggestionsComment
    ? `${baseAssistantContent}\n\n${suggestionsComment}`
    : baseAssistantContent;

  const created = createAiVersionAtomic(db, {
    sessionId: session.id,
    parentVersionId: baseVersion?.id ?? null,
    triggerMessageId: assistantMessage.id,
    assistantContent,
    tokenUsage,
    frontendStack,
    backendStack,
    entryFile,
    title: versionTitle,
    summary: versionSummary,
    files: mergedFiles,
    providerId,
    modelName: model,
  });

  const durationMs = finalizeRunRecord('completed', {
    resultVersionId: created.version.id,
    stopReason: 'completed',
    continuationCount: 0,
  });

  await emit({
    event: 'version_created',
    data: {
      version: created.version,
      files: created.files,
    },
  });

  await emit({
    event: 'done',
    data: {
      messageId: assistantMessage.id,
      versionId: created.version.id,
      usage: tokenUsage,
      runId,
      durationMs,
      isByok,
      stopReason: 'completed',
      continuationCount: 0,
      canContinue: false,
      checkpointSummary: null,
      ...(followUpSuggestions.length > 0 ? { followUpSuggestions } : {}),
    },
  });
}
