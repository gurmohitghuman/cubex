// The waterfall parts of the programmatic run reads (services/run-status.ts:
// get_run (action status), get_run (action list), get_run (action results) and their /api/v1 routes): a
// summary's spend, limit and per-step counts, and a result row's answering
// step, cost and trace. Bounded: the run's few tally rows, a page of results.
import { db } from '../lib/db';
import { snakeProviderField } from '../lib/enrich-provider-names';
import { waterfallConfigOf } from '../lib/waterfall/config';
import { waterfallStatusOf } from './waterfall-status';
import { storedTrace } from './waterfall-trace';
import { waterfallLeastUsd } from './waterfall-ai-out';
import { maskTrace } from '../lib/waterfall/agent-mask';
import { answersNeedSecrets } from './run-saved-keys';

const UNFINISHED = new Set(['pending', 'running', 'paused']);
// The summary part (none for a run that isn't a waterfall).
export function waterfallSummaryPart(
  r: any, userId: string,
): { waterfall?: Record<string, unknown>; cost_usd?: number; resume_least_usd?: number } {
  const s = r.ai_cost_usd === undefined ? null : waterfallStatusOf(r, userId);
  if (!s) return {};
  return {
    cost_usd: s.spent.total_usd,
    // Not finished, with a limit: the least a resume's spend_limit_usd takes.
    ...(s.run_limit_usd !== null && UNFINISHED.has(s.status)
      ? { resume_least_usd: waterfallLeastUsd(s.id, userId, s.max_per_row_usd) } : {}),
    waterfall: {
      result_type: s.result_type, dry: s.dry, answered_by_column: s.answered_by_column, spent: s.spent,
      run_limit_usd: s.run_limit_usd, max_per_row_usd: s.max_per_row_usd, pause_reason: s.pause_reason, steps: s.steps,
      ...(s.notes?.length ? { notes: s.notes.map(snakeProviderField) } : {}),
    },
  };
}

// The values the run wrote into a row's cells.
function cellsOf(extracted: string | null): Set<string> {
  try {
    return new Set(Object.values(JSON.parse(extracted ?? '{}') as Record<string, string>));
  } catch { return new Set(); }
}

// Per result row: the answering step's label, the row's cost and its trace. hasSecretsScope: whether the caller may
// read what a step got with a saved key (services/run-saved-keys.ts).
export function waterfallResultExtras(
  rawConfig: string | null, runId: string, userId: string, rowIndexes: number[], hasSecretsScope: boolean,
): Map<number, { answered_by: string | null; cost_usd: number | null; trace: unknown }> | null {
  const config = waterfallConfigOf(rawConfig);
  if (!config || rowIndexes.length === 0) return null;
  const labels = new Map(config.waterfall.steps.map(s => [s.id, s.label]));
  const rows = db.prepare(`SELECT row_index, response_data, extracted_fields, cost_usd FROM http_results
    WHERE run_id = ? AND user_id = ? AND row_index IN (SELECT value FROM json_each(?))`)
    .all(runId, userId, JSON.stringify(rowIndexes)) as Array<{ row_index: number; response_data: string | null;
      extracted_fields: string | null; cost_usd: number | null }>;
  const mask = answersNeedSecrets(runId, userId, hasSecretsScope) !== null;
  const out = new Map<number, { answered_by: string | null; cost_usd: number | null; trace: unknown }>();
  for (const r of rows) {
    const trace = storedTrace(r.response_data);
    out.set(r.row_index, {
      answered_by: trace?.answered_by ? labels.get(trace.answered_by) ?? null : null, cost_usd: r.cost_usd,
      trace: !trace ? null : mask ? maskTrace(trace.steps, cellsOf(r.extracted_fields)) : trace.steps,
    });
  }
  return out;
}
