// One enrichment tool called on 1-ENRICH_CALL_MAX_ITEMS items without a sheet (MCP run_enrichment with items, REST POST
// /api/v1/enrichments/:toolId/calls). The items become the rows of a hidden working table (setup-call.ts), one
// column per tool input, and the tool runs there through run_enrichment's own start (enrich-token-run.ts): every
// input mapped to its column, every output field (or those asked for) to a column of its name. Priced first, on
// the items in memory (enrich-call-estimate.ts: an estimate writes nothing). It starts even when its high end is
// over max_cost_usd, today's daily limit left, the treg balance or the token's cap (since 2026-12-15; it used to be
// refused): its spend limit is the lower of that high end and max_cost_usd, and it pauses where a limit runs out,
// as a sheet run does (get_run (action status) says why and how many items are left; control_run resumes it). It is
// refused before anything is made only when the tool has no known price (unless allow_unpriced) or max_cost_usd
// can't hold one item. The call is the run: get_run's status and results (an item's number is its row_index)
// answer for it, control_run pauses, resumes or stops it, and its run webhook is an enrichment run's. Its working
// table goes as a setup call's does (sweepSetupCalls).
import { db } from '../lib/db';
import { ENRICH_CALL_MAX_ITEMS } from '../lib/constants-setups';
import { MAX_ROWS_PER_SHEET, TREG_TOOL_ID_PATTERN } from '../lib/constants';
import { withoutChangeLog } from '../lib/change-log';
import { getTool } from './enrich-catalog';
import { createTable } from './table-crud';
import { addSheetColumn } from './column-add';
import { appendRows } from './rows-write';
import { txnFailMessage } from './data-plane-shared';
import { itemsOf, removeWorkingTable } from './setup-call';
import { tokenStartEnrichmentRun, type TokenEnrichArgs } from './enrich-token-run';
import { estimateEnrichCall } from './enrich-call-estimate';
import { noPriceNote } from './enrich-token-estimate';
import { readTokenSpend } from './token-spend';
import { micro, money, moneyUp } from '../lib/cost-ceiling';
import type { RunFail } from './run-shared';
import type { TokenCaller } from './run-start-token';
import type { CallFail } from './setup-call';
import { findColumnNameCollision } from '../lib/column-names';
import { v4 as uuidv4 } from 'uuid';

export interface EnrichCallInput {
  toolId: string; items: unknown; fields?: string[]; estimateOnly: boolean; maxCostUsd?: number | null;
  allowUnpriced?: boolean; webhookId?: string | null; maxCostPerRowUsd?: number | null;
}
export type EnrichCallOutcome =
  | { ok: { estimate_only: true; estimate: Record<string, unknown> } }
  | { ok: { run_id: string; run_type: 'enrichment'; items: number; status_column: string; output_columns: string[] } }
  | CallFail;

const STATUS = 'Status';
const bad = (message: string): RunFail => ({ fail: 'bad_request', message });

// What a refusal reads of the estimate (enrich-call-estimate.ts).
type Estimate = {
  price_known: boolean; estimated_cost_usd: { low: number; high: number } | null; may_pass_daily_limit: boolean;
  may_pass_balance?: boolean; daily_limit: { remaining_usd: number | null };
  per_row_usd: { low: number; high: number } | null;
};

// The working table's column names. Each output field keeps its own (get_run (action results) reads it by that name);
// an
// input named like one, in any case, gets " (input)", and the status column is "Status" unless a field or input
// takes it (an email check's tool answers a "status" field), then "Status 2" and on.
export function callColumns(used: string[], fields: string[]): { input: Map<string, string>; status: string } {
  const input = new Map(used.map(n => [n, findColumnNameCollision(n, fields) ? `${n} (input)` : n]));
  const names = [...fields, ...input.values()];
  let status = STATUS;
  for (let i = 2; findColumnNameCollision(status, names); i++) status = `${STATUS} ${i}`;
  return { input, status };
}

// Why a call can't start at all, or null: a tool with no known price can't be held to a limit (unless
// allow_unpriced), and max_cost_usd under one item's most would run nothing, unless no item pays (each reuses a
// found answer). Anything else starts, and pauses where a limit runs out.
export function callRefusal(est: Estimate, input: EnrichCallInput): string | null {
  if (!est.price_known) {
    return input.allowUnpriced ? null : 'This tool has no known price (it runs on your own provider key), so it '
      + 'can\'t be held to a ceiling. Pass allow_unpriced: true to run it anyway.';
  }
  const one = est.per_row_usd?.high ?? 0;
  const pays = (est.estimated_cost_usd?.high ?? 0) > 0;
  if (pays && input.maxCostUsd != null && micro(one) > micro(input.maxCostUsd)) {
    return `One item could cost up to ${moneyUp(one)}, more than max_cost_usd (${money(input.maxCostUsd)}), so `
      + `nothing could run. Raise max_cost_usd to at least ${moneyUp(one)}.`;
  }
  return null;
}

// What the estimate says when the call may pause before its last item (it starts anyway), or null.
export function callPauseNote(est: Estimate, input: EnrichCallInput, c: TokenCaller): string | null {
  const high = est.estimated_cost_usd?.high;
  if (!est.price_known || high == null) return null;
  const token = readTokenSpend(c.userId, c.tokenId);
  const limits = [
    input.maxCostUsd != null && micro(high) > micro(input.maxCostUsd)
      ? `max_cost_usd (${money(input.maxCostUsd)})` : '',
    est.may_pass_daily_limit ? `today's enrichment limit left (${money(est.daily_limit.remaining_usd ?? 0)})` : '',
    est.may_pass_balance ? 'your treg balance' : '',
    token && token.capUsd !== null && token.capUsd - token.spentUsd < high ? 'this access token\'s spend cap' : '',
  ].filter(Boolean);
  if (!limits.length) return null;
  return `It could cost up to ${moneyUp(high)}, more than ${limits.join(', ')}: it starts, and pauses where that `
    + 'runs out (get_run (action status) says why and how many items are left; control_run resumes it once raised).';
}

export async function callEnrichment(c: TokenCaller, input: EnrichCallInput): Promise<EnrichCallOutcome> {
  if (!TREG_TOOL_ID_PATTERN.test(input.toolId)) return bad('tool_id must be a tool id from find_enrichments.');
  const found = await getTool(input.toolId);
  if (!('ok' in found)) {
    return { fail: found.fail === 'not_found' || found.fail === 'hidden' ? 'not_found' : 'upstream',
      message: found.message };
  }
  const tool = found.ok;
  if (tool.async) return bad('This tool answers later (it starts a job): use run_enrichment on a sheet.');
  if (tool.list) {
    return bad('This tool adds rows (a list job), which a call can\'t hold: use run_enrichment on a sheet.');
  }
  const inputNames = tool.inputs.map(i => i.name);
  const items = itemsOf(input.items, inputNames, ENRICH_CALL_MAX_ITEMS, 'tool');
  if (typeof items === 'string') return bad(items);
  const known = tool.outputs.map(o => o.field);
  const fields = input.fields?.length ? input.fields : known;
  const unknown = fields.find(f => !known.includes(f));
  if (unknown !== undefined) {
    return bad(`"${unknown}" isn't an output field of this tool (find_enrichments get lists them).`);
  }
  if (fields.length === 0) return bad('This tool lists no output fields to keep.');
  const used = inputNames.filter(n => items.some(it => n in it));
  if (used.length === 0) return bad('No item has any of the tool\'s inputs.');

  const cols = callColumns(used, fields);
  // The working table's columns and rows, as a start makes them: priced in memory first.
  const columns = [...cols.input.values()];
  const rows = items.map(it => Object.fromEntries(Object.entries(it).map(([k, v]) => [cols.input.get(k) ?? k, v])));
  const args = {
    tool_id: input.toolId, column_name: cols.status,
    inputs: Object.fromEntries(used.map(n => [n, cols.input.get(n)!])),
    outputs: fields.map(f => ({ field: f, column_name: f })),
    ...(input.maxCostPerRowUsd != null ? { max_cost_per_row_usd: input.maxCostPerRowUsd } : {}),
    ...(input.webhookId ? { webhook_id: input.webhookId } : {}),
  };
  const priced = await estimateEnrichCall(c, tool, args, { columns, rows });
  if ('fail' in priced) return priced;
  const est = priced.ok;
  const { status_column: _s, ...all } = est;
  // With no price, max_cost_usd is the limit it starts with (below): the estimate says that one.
  const max = est.price_known ? null : input.maxCostUsd ?? null;
  const rest = max === null ? all : { ...all, spend_limit_usd: max,
    notes: all.notes.map(n => (n === noPriceNote(null) ? noPriceNote(max) : n)) };
  // The estimate's note: why a start would be refused, or else that it may pause at a limit (never both).
  const no = callRefusal(est, input);
  const note = no ?? callPauseNote(est, input, c);
  const estimate = note ? { ...rest, notes: [...(rest.notes ?? []), note] } : rest;
  if (input.estimateOnly) return { ok: { estimate_only: true, estimate } };
  if (no) return { fail: 'over_ceiling', message: no, estimate };

  const made = withoutChangeLog(() => createTable(c.userId, `Enrichment call ${uuidv4()}`, { hidden: true }));
  if ('fail' in made) return bad(made.message);
  const { id: tableId, sheetId } = made.ok;
  let started = false;
  try {
    for (const name of columns) {
      const added = withoutChangeLog(() => addSheetColumn(sheetId, c.userId, name, { seedEmptyRow: false }));
      if ('fail' in added) return bad(added.error);
    }
    const appended = withoutChangeLog(() => appendRows(sheetId, c.userId, rows));
    if ('fail' in appended) return bad(txnFailMessage(appended, MAX_ROWS_PER_SHEET));
    // Its limit: the high end, or max_cost_usd when lower (it pauses there; the daily limit, the balance and the
    // token's cap pause it as they do any run). A tool with no price has only max_cost_usd, for what treg charges.
    const high = est.estimated_cost_usd?.high;
    const limit = high ? Math.min(high, input.maxCostUsd ?? high) : input.maxCostUsd ?? null;
    const out = await tokenStartEnrichmentRun(c, {
      ...args, sheet_id: sheetId, ...(limit ? { spend_limit_usd: limit } : {}),
    } as TokenEnrichArgs);
    if ('fail' in out) return out;
    const runId = (out.ok as { run_id: string }).run_id;
    db.prepare('INSERT INTO enrichment_item_calls (id, user_id, table_id, sheet_id, items) VALUES (?, ?, ?, ?, ?)')
      .run(runId, c.userId, tableId, sheetId, items.length);
    started = true;
    return { ok: { run_id: runId, run_type: 'enrichment', items: items.length, status_column: cols.status,
      output_columns: fields } };
  } finally {
    if (!started) removeWorkingTable(c.userId, tableId);
  }
}
