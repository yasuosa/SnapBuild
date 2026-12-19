import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  type AgentMode,
  type AgentRunCheckpoint,
  type AgentStopReason,
  type AgentToolSource,
  type GenerationRun,
  type GenerationRunStatus,
  type GenerationStep,
  type GenerationStepKind,
} from '@snapbuild/shared';
import {
  type Row,
  MAX_CHECKPOINT_JSON_BYTES,
  parseCheckpointJson,
  serializeCheckpointBounded,
  mapGenerationRunRow,
  mapGenerationStepRow,
} from './shared.js';

// ========================= Generation Runs & Steps =========================

function sanitizeCheckpointJsonForStorage(raw: string | null): string | null {
  if (raw == null) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (Buffer.byteLength(trimmed, 'utf8') <= MAX_CHECKPOINT_JSON_BYTES) {
    return trimmed;
  }
  const parsed = parseCheckpointJson(trimmed);
  if (parsed) {
    return serializeCheckpointBounded(parsed, MAX_CHECKPOINT_JSON_BYTES);
  }
  console.warn('[db] checkpoint_json 超出 16KB 且无法解析为合法断点结构，已丢弃写入');
  return null;
}

export function updateGenerationRun(
  db: DatabaseSync,
  runId: string,
  patch: {
    resultVersionId?: string | null;
    mode?: AgentMode;
    activeSkills?: string[];
    status?: GenerationRunStatus;
    stepCount?: number;
    toolCallCount?: number;
    inputTokens?: number;
    outputTokens?: number;
    cachedInputTokens?: number;
    isByok?: boolean;
    durationMs?: number;
    stopReason?: AgentStopReason;
    continuationCount?: number;
    checkpointJson?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    finishedAt?: number | null;
  },
): void {
  const existingRow = db.prepare('SELECT * FROM generation_runs WHERE id = ?').get(runId) as
    | Row
    | undefined;
  if (!existingRow) {
    return;
  }
  const existing = mapGenerationRunRow(existingRow);
  const existingStopReason =
    existingRow.stop_reason == null ? null : String(existingRow.stop_reason);
  const existingCheckpointJson =
    existingRow.checkpoint_json == null ? null : String(existingRow.checkpoint_json);
  const nextCheckpointJson =
    patch.checkpointJson !== undefined
      ? sanitizeCheckpointJsonForStorage(patch.checkpointJson)
      : existingCheckpointJson;
  const nextContinuationCount =
    patch.continuationCount !== undefined
      ? Math.max(0, Math.floor(Number(patch.continuationCount) || 0))
      : existing.continuationCount ?? 0;

  db.prepare(
    `UPDATE generation_runs
     SET result_version_id = ?,
         mode = ?,
         active_skills_json = ?,
         status = ?,
         step_count = ?,
         tool_call_count = ?,
         input_tokens = ?,
         output_tokens = ?,
         cached_input_tokens = ?,
         is_byok = ?,
         duration_ms = ?,
         stop_reason = ?,
         continuation_count = ?,
         checkpoint_json = ?,
         error_code = ?,
         error_message = ?,
         finished_at = ?
     WHERE id = ?`,
  ).run(
    patch.resultVersionId !== undefined ? patch.resultVersionId : existing.resultVersionId,
    patch.mode ?? existing.mode,
    JSON.stringify(patch.activeSkills ?? existing.activeSkills),
    patch.status ?? existing.status,
    patch.stepCount ?? existing.stepCount,
    patch.toolCallCount ?? existing.toolCallCount,
    patch.inputTokens ?? existing.inputTokens,
    patch.outputTokens ?? existing.outputTokens,
    patch.cachedInputTokens ?? existing.cachedInputTokens ?? 0,
    (patch.isByok ?? existing.isByok ?? false) ? 1 : 0,
    patch.durationMs ?? existing.durationMs,
    patch.stopReason !== undefined ? patch.stopReason : existingStopReason,
    nextContinuationCount,
    nextCheckpointJson,
    patch.errorCode !== undefined ? patch.errorCode : existing.errorCode,
    patch.errorMessage !== undefined ? patch.errorMessage : existing.errorMessage,
    patch.finishedAt !== undefined ? patch.finishedAt : existing.finishedAt,
    runId,
  );
}

export function createGenerationStep(
  db: DatabaseSync,
  input: {
    runId: string;
    stepIndex: number;
    callId?: string | null;
    kind: GenerationStepKind;
    toolName: string;
    toolSource: AgentToolSource;
    argsPreview: Record<string, unknown>;
    resultSummary: string;
    isError: boolean;
    durationMs: number;
  },
): GenerationStep {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO generation_steps (
      id, run_id, step_index, call_id, kind, tool_name, tool_source,
      args_preview_json, result_summary, is_error, duration_ms, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.runId,
    input.stepIndex,
    input.callId ?? null,
    input.kind,
    input.toolName,
    input.toolSource,
    JSON.stringify(input.argsPreview ?? {}),
    input.resultSummary,
    input.isError ? 1 : 0,
    Math.max(0, Math.round(input.durationMs)),
    now,
  );

  const row = db.prepare('SELECT * FROM generation_steps WHERE id = ?').get(id) as Row;
  return mapGenerationStepRow(row);
}

export function getGenerationRun(db: DatabaseSync, runId: string): GenerationRun | null {
  const row = db.prepare('SELECT * FROM generation_runs WHERE id = ?').get(runId) as
    | Row
    | undefined;
  return row ? mapGenerationRunRow(row) : null;
}

export function getGenerationRunCheckpoint(
  db: DatabaseSync,
  runId: string,
): AgentRunCheckpoint | null {
  const row = db
    .prepare('SELECT checkpoint_json FROM generation_runs WHERE id = ?')
    .get(runId) as Row | undefined;
  if (!row) {
    return null;
  }
  return parseCheckpointJson(row.checkpoint_json);
}

export function listGenerationSteps(db: DatabaseSync, runId: string): GenerationStep[] {
  const rows = db
    .prepare(
      `SELECT * FROM generation_steps
       WHERE run_id = ?
       ORDER BY step_index ASC, created_at ASC, rowid ASC`,
    )
    .all(runId) as Row[];
  return rows.map(mapGenerationStepRow);
}

export function listGenerationRuns(
  db: DatabaseSync,
  sessionId: string,
  limit = 30,
  includeSteps = true,
): GenerationRun[] {
  const rows = db
    .prepare(
      `SELECT * FROM generation_runs
       WHERE session_id = ?
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .all(sessionId, limit) as Row[];

  const runs = rows.map(mapGenerationRunRow);
  if (!includeSteps || runs.length === 0) {
    return runs;
  }

  const placeholders = runs.map(() => '?').join(', ');
  const stepRows = db
    .prepare(
      `SELECT * FROM generation_steps
       WHERE run_id IN (${placeholders})
       ORDER BY step_index ASC, created_at ASC, rowid ASC`,
    )
    .all(...runs.map((r) => r.id)) as Row[];

  const stepsByRunId = new Map<string, GenerationStep[]>();
  for (const stepRow of stepRows) {
    const step = mapGenerationStepRow(stepRow);
    const list = stepsByRunId.get(step.runId);
    if (list) {
      list.push(step);
    } else {
      stepsByRunId.set(step.runId, [step]);
    }
  }

  for (const run of runs) {
    run.steps = stepsByRunId.get(run.id) ?? [];
  }

  return runs;
}
