// What a column run could cost, column by column, before anything starts (a
// pure read; services/column-run.ts). Each column is priced as its column
// menu prices a rerun (run-controls-estimate.ts): on the rows its mode picks
// among the chosen ones, with its own newest setup. Once the columns it waits
// for have run, a column can take more rows than it would now: in an
// out-of-date mode the earlier runs can change what it reads, and an "Only run
// if" reading a column another chosen column changes (or a clean, formula or
// lookup column worked out from one) can pass on rows it keeps out now. Such a
// column is priced at most (at_most): on its own rows plus the rows those
// earlier columns take, never more than it could take at all (every row in
// scope; with such a rule, as if it passed on each), at its price for those
// rows, rounded up. So max_cost_usd = high_usd + row_most_usd lets every column
// finish when its rows cost what the estimate says.
import { db } from '../lib/db';
import { estimateRunControl, type RunControlEstimate } from './run-controls-estimate';
import { ROWS } from './column-run-step';
import type { ColumnRunMode } from './column-run-input';
import type { ColumnRunPlanned } from './column-run-plan';
import type { RunFail } from './run-shared';
import type { RunKind } from './run-controls-column';
import { minStartOf, rowStartOf, type SetupCeiling } from './setup-ceiling';
import { microUsdUp, roundUsd as round, roundUsdUp as roundUp, type CeilingFigures } from '../lib/cost-ceiling';

export interface ColumnEstimate {
  column: string; kind: RunKind; layer: number; rows: number;
  // A range in dollars; null when Cubex has no price for it (an HTTP API, a provider on your own key, a model).
  low_usd: number | null; high_usd: number | null;
  // An AI column's most for one row, which its run's spend limit keeps room for; else null.
  row_most_usd: number | null;
  // An enrichment's or waterfall's most for one row (its run limit is never under it): the least its share of a
  // max_cost_usd must hold to start. Only on those columns.
  max_per_row_usd?: number;
  sends_requests: boolean; // an HTTP API column: one request a row, no price here
  at_most: boolean;        // priced over more rows than it takes now (see above)
  note: string | null;
}
export interface ColumnRunEstimate {
  rows_in_scope: number;
  low_usd: number; high_usd: number;
  row_most_usd: number; // summed over the priced AI columns: what a ceiling keeps on top of high_usd
  unpriced: string[];   // columns that cost something no price is known for
  columns: ColumnEstimate[];
}

const STALE: ReadonlySet<ColumnRunMode> = new Set(['out_of_date', 'empty_or_out_of_date']);
const notes = (...parts: Array<string | null | false>) => parts.filter(Boolean).join(' ') || null;
const count = (n: number) => n.toLocaleString('en-US');

// layer: 1-based, as get_run (action setup) shows it and a setup's estimate does.
const zero = (c: { column: string; kind: RunKind; layer: number }): ColumnEstimate => ({
  column: c.column, kind: c.kind, layer: c.layer + 1, rows: 0, low_usd: 0, high_usd: 0, row_most_usd: null,
  sends_requests: c.kind === 'http', at_most: false, note: 'No row needs it now.',
});

function viewOf(c: { column: string; layer: number }, e: RunControlEstimate): ColumnEstimate {
  const http = e.kind === 'http';
  return {
    column: c.column, kind: e.kind, layer: c.layer + 1, rows: e.rows,
    low_usd: http || e.lowUsd === null ? null : round(e.lowUsd),
    high_usd: http || e.highUsd === null ? null : roundUp(e.highUsd),
    // An HTTP API column's note only says it sends a request a row with no price: sends_requests says that.
    row_most_usd: e.rowMostUsd ?? null,
    ...(e.maxPerRowUsd != null ? { max_per_row_usd: e.maxPerRowUsd } : {}),
    sends_requests: http, at_most: false, note: http ? null : e.note,
  };
}

// What `rows` of the rows a wider estimate counts could cost, rounded up: an enrichment's rows reusing a found answer
// cost nothing there, so all of `rows` may be among the others (null: no price, or an HTTP API's requests).
function highFor(wide: RunControlEstimate, rows: number): number | null {
  if (wide.highUsd === null || wide.kind === 'http') return null;
  const paid = wide.rows - wide.reusedRows;
  return paid > 0 ? roundUp(wide.highUsd * Math.min(rows, paid) / paid) : 0;
}

function atMostNote(stale: boolean, rule: boolean, earlier: number, rows: number): string {
  const reads = `the columns before it may change what it reads on up to ${count(earlier)} rows`;
  const gate = `its "Only run if" reads columns this run changes, so it may take up to ${count(rows)} rows`;
  return `At most: ${stale && rule ? `${reads}, and ${gate}` : stale ? reads : gate}.`;
}

// within: the chosen rows' places (null: every row of the sheet).
export async function estimateColumnRun(
  userId: string, sheetId: string, plan: ColumnRunPlanned, mode: ColumnRunMode, within: number[] | null,
): Promise<{ ok: ColumnRunEstimate } | RunFail> {
  const inScope = within?.length
    ?? db.prepare('SELECT COUNT(*) FROM rows WHERE sheet_id = ? AND user_id = ?').pluck()
      .get(sheetId, userId) as number;
  const out: ColumnEstimate[] = [];
  // ignoreRule: as if its "Only run if" passed on every row (an estimate's option only).
  const price = async (i: number, rows: typeof ROWS[ColumnRunMode], ignoreRule = false) => {
    const c = plan.columns[i];
    return estimateRunControl(userId, sheetId, { kind: c.kind, main: c.column }, { rows, within }, null,
      { ignoreRule });
  };
  // Each column after the ones it waits for (layer order), so their rows are known.
  const order = plan.columns.map((_, i) => i).sort((a, b) => plan.columns[a].layer - plan.columns[b].layer);
  const rowsOf = new Map<number, number>();
  for (const i of order) {
    const c = plan.columns[i];
    const own = await price(i, ROWS[mode]);
    if ('fail' in own && !own.nothingToRun) return own;
    let est = 'ok' in own ? viewOf(c, own.ok) : zero(c);
    // The rows the columns it waits for take, directly or further back.
    const before = new Set<number>();
    const walk = (j: number) => plan.columns[j].waitsFor.forEach(k => {
      if (!before.has(k)) { before.add(k); walk(k); }
    });
    walk(i);
    const earlier = [...before].reduce((sum, k) => sum + (rowsOf.get(k) ?? 0), 0);
    // Rows it may take once those have run: in an out-of-date mode, any row in scope; with a rule reading what
    // another chosen column changes (not its own columns: its rows are picked before it writes), any row its
    // mode picks, as if the rule passed on each.
    const mine = new Set(plan.writes[i]);
    const stale = STALE.has(mode) && est.rows < inScope;
    const rule = c.ruleReads.some(r => !mine.has(r) && plan.changes.includes(r));
    if (earlier > 0 && (stale || rule)) {
      const wide = await price(i, stale ? 'all' : ROWS[mode], rule);
      if ('fail' in wide && !wide.nothingToRun) return wide;
      if ('ok' in wide && wide.ok.rows > est.rows) {
        const rows = Math.min(wide.ok.rows, est.rows + earlier);
        // A column with no row now: the wider estimate's own note (no price, a fetch fee), from $0 at the low end.
        const base = est.rows > 0 ? est : { ...viewOf(c, wide.ok), low_usd: est.sends_requests ? null : 0 };
        est = {
          ...base, rows, high_usd: highFor(wide.ok, rows), row_most_usd: wide.ok.rowMostUsd ?? est.row_most_usd,
          at_most: true, note: notes(atMostNote(stale, rule, earlier, rows), base.note),
        };
      }
    }
    rowsOf.set(i, est.rows);
    out[i] = est;
  }
  const priced = out.filter(c => c.high_usd !== null);
  return {
    ok: {
      rows_in_scope: inScope,
      low_usd: round(priced.reduce((s, c) => s + (c.low_usd ?? 0), 0)),
      high_usd: roundUp(priced.reduce((s, c) => s + (c.high_usd ?? 0), 0)),
      row_most_usd: microUsdUp(priced.reduce((s, c) => s + (c.row_most_usd ?? 0), 0)),
      unpriced: out.filter(c => c.rows > 0 && !c.sends_requests && c.high_usd === null).map(c => c.column),
      columns: out,
    },
  };
}

// What max_cost_usd is checked against (lib/cost-ceiling.ts), and the ceiling kept in the record
// (setup-ceiling.ts: each AI, enrichment and waterfall column starts with what is left of it).
export function columnCeilingFigures(e: ColumnRunEstimate): CeilingFigures {
  const start = minStartOf(e.columns.filter(c => !c.sends_requests));
  return {
    highUsd: e.high_usd, unpriced: e.unpriced, rowMostUsd: e.row_most_usd,
    rowMostSteps: e.columns.filter(c => c.high_usd !== null && (c.row_most_usd ?? 0) > 0).length,
    minStartUsd: start.usd, minStartShared: start.shared,
  };
}

export function columnCeilingOf(e: ColumnRunEstimate, c: { maxCostUsd: number; allowUnpriced: boolean })
  : SetupCeiling {
  return {
    maxCostUsd: c.maxCostUsd, allowUnpriced: c.allowUnpriced,
    highUsd: e.columns.map(x => (x.sends_requests ? 0 : x.high_usd)),
    rowMostUsd: e.columns.map(x => (x.sends_requests || x.high_usd === null ? 0 : x.row_most_usd ?? 0)),
    rowStartUsd: e.columns.map(x => (x.sends_requests ? 0 : rowStartOf(x))),
  };
}
