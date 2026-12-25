// Over 200 lines: the summary and results readers of both run kinds, one contract for MCP and /api/v1.
// Lean run-status + per-row-results readers for the programmatic surfaces
// (/api/v1 run endpoints + the MCP get_run (action status) tool). Deliberately NOT the
// UI's SELECT-* dumps: summaries omit prompts/configs (fetchable elsewhere,
// and configs can embed key REFERENCES), and results are keyset-paged by
// row_index with the row's STABLE id joined on (v1 clients address by id).
import { db } from '../lib/db';
import { parseTargetRows } from '../lib/run-targets';
import { aiRunDataColumn } from '../lib/ai-data-column';
import { parseSearchQueries } from '../lib/ai-data-cell';
import { aiRowOutcomes, searchSettings, type RunSearchSettings } from './ai-run-outcomes';
import { enrichConfigOf, enrichResultExtras, enrichSummaryPart } from './run-status-enrich';
import { waterfallResultExtras, waterfallSummaryPart } from './waterfall-run-status';
import { answersNeedSecrets } from './run-saved-keys';
import { tokenCapWords } from './run-pause-words';
import { waitingPart, type RunWaitingView } from './run-waiting-status';
import { resumeLeastPart } from './ai-run-floor';
import { tokensOf, type PaidWith, type RowTokens } from '../lib/responses-adapter';

export interface RunSummary {
  id: string;
  sheet_id: string;
  type: 'ai' | 'http';
  // AI: "<name> (Output)", or "<name> (Status)" with output_columns; HTTP: master/status column
  column_name: string | null;
  model?: string | null;        // AI only
  concurrency?: number;         // AI only: rows processed at once
  output_columns?: string[];    // AI structured run: the typed columns it fills
  data_column?: string;         // AI run with web tools: the "(Data)" column listing its sources
  status: string;
  processed_rows: number;
  total_rows: number;
  target_row_count: number | null; // non-null when the run targets a row subset
  error_message: string | null;
  // Rows that came back ❌ vs with a result. A run is "completed" when it has
  // processed every row, failed ones included, so these say whether it worked.
  failed_rows: number;
  succeeded_rows: number;
  // AI runs: what the rows so far cost (OpenRouter's usage.cost, web fees
  // included; null when none reported it) and how many searches ran.
  // Enrichment runs: what the run's treg calls cost so far (Cubex's ledger).
  cost_usd?: number | null;
  // AI rows on the user's own provider key (BYOK): what that provider charged;
  // cost_usd is then OpenRouter's fee alone. Absent when no row ran that way.
  provider_cost_usd?: number;
  // AI rows per payer (migration 055): own_key, or OpenRouter credits (a row
  // the own key couldn't serve falls back to them). Absent when no row said.
  rows_paid_with?: { own_key: number; credits: number };
  searches?: number | null;
  enrichment?: Record<string, unknown>;
  // A waterfall run: its result type, spend (treg and AI) against its limit,
  // and per step the rows that reached it, it answered, failed or skipped.
  waterfall?: Record<string, unknown>;
  daily_limit?: Record<string, unknown>;
  // AI runs with web search: the engine sent, the engine the searches run on,
  // the billed mode and the per-row cap. engine null: a run from before
  // engines could be chosen (OpenRouter's default).
  web_search?: RunSearchSettings;
  // Its "Only run if" rule, and the rows it kept out ("⏭️ Condition not met",
  // not in total_rows; counted once the run has started).
  run_if?: string;
  condition_skipped_rows?: number;
  // AI runs with a hard spend limit (migration 051): the limit, in USD, and
  // while not finished the least a resume takes (services/ai-run-floor.ts;
  // a waterfall's too: services/waterfall-ai-out.ts).
  spend_limit_usd?: number;
  resume_least_usd?: number;
  // A run that paused itself: why, and what to do (token_cap, spend_limit,
  // provider_errors, storage, stalled; an enrichment's own reasons are under enrichment).
  pause_reason?: string;
  pause_message?: string | null;
  waiting?: RunWaitingView;   // running or pending, its rows waiting for another run (services/run-waiting-status.ts)
  created_at: string;
  updated_at: string;
}

// An index-only range scan on (run_id, status) (migrations 005, 008): about
// 30 ms for a run with a million results, so get_run (action list) over many huge runs adds up.
export function rowOutcomes(
  table: 'ai_results' | 'http_results', runId: string,
): { failed_rows: number; succeeded_rows: number } {
  const counts = db.prepare(`SELECT status, COUNT(*) AS n FROM ${table} WHERE run_id = ? GROUP BY status`)
    .all(runId) as Array<{ status: string; n: number }>;
  const n = (s: string) => counts.find(c => c.status === s)?.n ?? 0;
  return { failed_rows: n('failed'), succeeded_rows: n('completed') + n('accepted') };
}

const rulePart = (runIf: string | null | undefined, skipped: number | null | undefined) =>
  (runIf ? { run_if: runIf, condition_skipped_rows: skipped ?? 0 } : {});

const runIfOf = (config: string | null): string | null => {
  try {
    const c = JSON.parse(config ?? 'null');
    return typeof c?.runIf === 'string' ? c.runIf : null;
  } catch { return null; }
};

function outputColumnNames(json: string | null): string[] | null {
  if (!json) return null;
  try { return (JSON.parse(json) as Array<{ columnName: string }>).map(s => s.columnName); } catch { return null; }
}

// An AI run that paused itself at its access token's spend cap says why, and
// whether the cap leaves room to resume it now (services/token-spend.ts).
type CapPaused = { user_id?: string; status: string; pause_reason?: string | null; access_token_id?: string | null };
function capPausePart(r: CapPaused) {
  if (r.status !== 'paused' || r.pause_reason !== 'token_cap' || !r.user_id) return {};
  return {
    pause_reason: 'token_cap',
    pause_message: tokenCapWords(r.user_id, r.access_token_id),
  };
}

// An AI or HTTP API run that paused itself for a reason it stored the words
// of (lib/run-pool.ts, services/stalled-runs.ts): an AI run's own spend limit,
// its provider failing row after row, a database that couldn't be written, a
// worker that kept stopping, an AI run's web fetch engine refused by OpenRouter.
const SELF_PAUSES = new Set(['spend_limit', 'provider_errors', 'storage', 'stalled', 'web_engine']);
function selfPausePart(r: { status: string; pause_reason?: string | null; error_message?: string | null }) {
  if (r.status !== 'paused' || !r.pause_reason || !SELF_PAUSES.has(r.pause_reason)) return {};
  return { pause_reason: r.pause_reason, pause_message: r.error_message ?? null };
}

// One ai_runs row as a summary (the SELECTs here and in run-list.ts list the
// columns it reads, written out so the SQL schema test checks them). Says which
// columns the run fills, so a caller reading a structured run knows where its
// values landed.
export function aiRunSummaryFromRow(r: any): RunSummary {
  const outputs = outputColumnNames(r.output_columns);
  const data = aiRunDataColumn(r);
  const search = searchSettings(r);
  return {
    id: r.id, sheet_id: r.sheet_id, type: 'ai', column_name: r.column_name,
    model: r.model, concurrency: r.concurrency,
    ...(outputs ? { output_columns: outputs } : {}), ...(data ? { data_column: data } : {}),
    ...(search ? { web_search: search } : {}),
    ...(typeof r.spend_limit_usd === 'number' ? { spend_limit_usd: r.spend_limit_usd } : {}),
    status: r.status, processed_rows: r.processed_rows,
    total_rows: r.total_rows, target_row_count: parseTargetRows(r.target_rows)?.length ?? null,
    error_message: r.error_message, ...capPausePart(r), ...selfPausePart(r), ...aiRowOutcomes(r.id, r.user_id),
    ...rulePart(r.run_if, r.condition_skipped_rows), ...waitingPart(r),
    created_at: r.created_at, updated_at: r.updated_at,
  };
}

export function getAiRunSummary(runId: string, userId: string): RunSummary | null {
  const r = db.prepare(`
    SELECT id, sheet_id, column_name, model, concurrency, status, processed_rows, total_rows, error_message,
           target_rows, created_at, updated_at, output_columns, data_column, use_openrouter_web_search,
           web_search_engine, web_search_engine_used, web_search_mode, web_search_max_per_row,
           run_if, condition_skipped_rows, pause_reason, access_token_id, user_id, spend_limit_usd,
           spend_cut_off_micro, spend_next_row_micro, waiting_on
    FROM ai_runs WHERE id = ? AND user_id = ?
  `).get(runId, userId) as any;
  // One run's summary only (not get_run (action list)): its least resume limit reads its usage record.
  return r ? { ...aiRunSummaryFromRow(r), ...resumeLeastPart(runId, userId, r) } : null;
}

export function getHttpRunSummary(runId: string, userId: string): RunSummary | null {
  const r = db.prepare(`
    SELECT id, sheet_id, master_column_name, status, processed_rows, total_rows,
           error_message, target_rows, created_at, updated_at,
           config, spent_micro, pause_reason, skipped_rows, dest_sheet_id, list_rows_added, condition_skipped_rows,
           ai_cost_usd, ai_provider_cost_usd, ai_cut_off_micro, placeholder_work, autorun_id, waiting_on
    FROM http_runs WHERE id = ? AND user_id = ?
  `).get(runId, userId) as any;
  return r ? httpRunSummaryFromRow(r, userId, true) : null;
}

// One http_runs row as a summary; an enrichment run adds its tool, cost and
// limits (run-status-enrich.ts). full: one run's status (list progress too).
export function httpRunSummaryFromRow(r: any, userId: string, full: boolean): RunSummary {
  return {
    id: r.id, sheet_id: r.sheet_id, type: 'http', column_name: r.master_column_name,
    status: r.status, processed_rows: r.processed_rows,
    total_rows: r.total_rows, target_row_count: parseTargetRows(r.target_rows)?.length ?? null,
    error_message: r.error_message, ...rowOutcomes('http_results', r.id),
    ...enrichSummaryPart(r, userId, full), ...waterfallSummaryPart(r, userId),
    ...rulePart(runIfOf(r.config), r.condition_skipped_rows), ...selfPausePart(r),
    ...waitingPart({ ...r, user_id: userId }), created_at: r.created_at, updated_at: r.updated_at,
  };
}

export interface RunResultsPage {
  results: Array<{
    row_id: string | null;   // stable rows.id; null if the row was deleted since
    row_index: number;
    status: string;
    value?: string | null;                       // AI output
    extracted_fields?: Record<string, unknown>;  // HTTP extractions
    error_message: string | null;
    // AI: what the row cost (null: not reported), the searches that ran and
    // every search call ({query, ran}); the last two only with web search.
    // Enrichments: what the row's treg calls cost, and who found it.
    cost_usd?: number | null;
    // AI on the user's own provider key: what it charged (null: OpenRouter didn't say).
    provider_cost_usd?: number | null;
    paid_with?: PaidWith | null;                 // AI: who paid (null: an older row, or OpenRouter didn't say)
    tokens?: RowTokens;                          // AI: input, output and reasoning tokens (null: not reported)
    found_by?: string | null;
    answered_by?: string | null;                 // a waterfall row: the step that answered
    trace?: unknown;                             // a waterfall row: what each step did
    answer?: unknown;
    answer_cut?: string[];
    searches?: number;
    search_queries?: Array<{ query: string; ran: boolean }>;
  }>;
  next_cursor: number | null;
}

// Which per-row results to return. 'failed' is the diagnostic case (why did
// 200 of 1000 rows come back blank?) and MUST filter in SQL, not after paging —
// post-filtering a page would return an empty array alongside a non-null cursor,
// making a caller think it had seen everything when it had seen one page of
// successes. 'all' preserves the original unfiltered behavior.
export type RunResultStatusFilter = 'failed' | 'completed' | 'all';

// SQL fragment + params for a status filter. Both tables spell an error 'failed'
// (ai_results and http_results CHECK constraints agree), so one mapping serves.
function statusClause(filter: RunResultStatusFilter): { sql: string; params: string[] } {
  if (filter === 'all') return { sql: '', params: [] };
  return { sql: 'AND res.status = ?', params: [filter] };
}

// Keyset page over a run's per-row results, ordered by row_index. `after` is
// the previous page's next_cursor (-1 for the first page). Returns null when
// the run doesn't exist / isn't owned.
export function getAiRunResults(
  runId: string, userId: string, after: number, limit: number,
  filter: RunResultStatusFilter = 'all',
): RunResultsPage | null {
  const run = db.prepare('SELECT sheet_id FROM ai_runs WHERE id = ? AND user_id = ?')
    .get(runId, userId) as { sheet_id: string } | undefined;
  if (!run) return null;
  const f = statusClause(filter);
  const rows = db.prepare(`
    SELECT res.row_index, res.status, res.output_value, res.error_message, r.id AS row_id,
           res.cost_usd, res.web_searches, res.web_search_queries, res.provider_cost_usd, res.paid_with,
           res.prompt_tokens, res.completion_tokens, res.reasoning_tokens
    FROM ai_results res
    LEFT JOIN rows r ON r.sheet_id = ? AND r.user_id = res.user_id AND r.row_index = res.row_index
    WHERE res.run_id = ? AND res.user_id = ? AND res.row_index > ? ${f.sql}
    ORDER BY res.row_index ASC LIMIT ?
  `).all(run.sheet_id, runId, userId, after, ...f.params, limit) as any[];
  return {
    results: rows.map(r => {
      const queries = parseSearchQueries(r.web_search_queries);
      return {
        row_id: r.row_id ?? null, row_index: r.row_index, status: r.status,
        value: r.output_value, error_message: r.error_message, cost_usd: r.cost_usd ?? null,
        // On the own key always (null: OpenRouter didn't say what the provider charged).
        ...(r.provider_cost_usd === null && r.paid_with !== 'own_key'
          ? {} : { provider_cost_usd: r.provider_cost_usd }),
        paid_with: r.paid_with ?? null,
        tokens: tokensOf({ promptTokens: r.prompt_tokens, completionTokens: r.completion_tokens,
          reasoningTokens: r.reasoning_tokens }),
        ...(queries ? { searches: r.web_searches ?? 0, search_queries: queries } : {}),
      };
    }),
    next_cursor: rows.length === limit ? rows[rows.length - 1].row_index : null,
  };
}

// answers: each row's stored answer too (the paths stored_answers' add_column takes). A caller without the 'secrets'
// scope isn't given what a request with a saved key got (services/run-saved-keys.ts): needsSecrets says why, and a
// waterfall's trace leaves it out.
export function getHttpRunResults(
  runId: string, userId: string, after: number, limit: number, filter: RunResultStatusFilter,
  o: { answers: boolean; hasSecretsScope: boolean },
): RunResultsPage | { needsSecrets: string } | null {
  const { answers, hasSecretsScope } = o;
  const run = db.prepare('SELECT sheet_id, config FROM http_runs WHERE id = ? AND user_id = ?')
    .get(runId, userId) as { sheet_id: string; config: string | null } | undefined;
  if (!run) return null;
  const enrichment = enrichConfigOf(run.config) !== null;
  const waterfall = !enrichment;
  const f = statusClause(filter);
  const rows = db.prepare(`
    SELECT res.row_index, res.status, res.extracted_fields, res.error_message, r.id AS row_id
    FROM http_results res
    LEFT JOIN rows r ON r.sheet_id = ? AND r.user_id = res.user_id AND r.row_index = res.row_index
    WHERE res.run_id = ? AND res.user_id = ? AND res.row_index > ? ${f.sql}
    ORDER BY res.row_index ASC LIMIT ?
  `).all(run.sheet_id, runId, userId, after, ...f.params, limit) as any[];
  const extras = enrichment || answers
    ? enrichResultExtras(runId, userId, rows.map(r => r.row_index), answers) : null;
  const traces = waterfall
    ? waterfallResultExtras(run.config, runId, userId, rows.map(r => r.row_index), hasSecretsScope) : null;
  // Asked once the answers are read: a run going on may just have read its first key.
  const needsSecrets = answers ? answersNeedSecrets(runId, userId, hasSecretsScope) : null;
  if (needsSecrets) return { needsSecrets };
  return {
    results: rows.map(r => {
      let extracted: Record<string, unknown> = {};
      try { extracted = r.extracted_fields ? JSON.parse(r.extracted_fields) : {}; } catch { /* {} */ }
      const x = extras?.get(r.row_index);
      return {
        row_id: r.row_id ?? null, row_index: r.row_index, status: r.status,
        extracted_fields: extracted, error_message: r.error_message,
        ...(enrichment ? {
          cost_usd: x?.cost_usd ?? null, found_by: x?.found_by ?? null,
          ...(x?.reused_answer_from ? { reused_answer_from: x.reused_answer_from } : {}),
        } : {}),
        ...(answers ? { answer: x?.answer ?? null, ...(x?.answer_cut ? { answer_cut: x.answer_cut } : {}) } : {}),
        ...(traces?.get(r.row_index) ?? {}),
      };
    }),
    next_cursor: rows.length === limit ? rows[rows.length - 1].row_index : null,
  };
}
