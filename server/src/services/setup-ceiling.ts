// A setup's cost ceiling while it runs (apply_setup's or run_columns'
// max_cost_usd, kept with the estimate's figures when it was applied:
// setup-apply.ts, column-run.ts). When it holds every step's need, what
// follows applies; when it doesn't, underCeiling below shares it. The token's
// spend cap is checked before each spending step too (moved here from
// setup-runner.ts). What is left for a step: the ceiling, less what the steps
// started spent or may still spend (a run still going counts at its own
// limit, or what it spent if more; an AI run's calls cut off before they
// answered count as spent), less what the steps not started yet need,
// so a step never takes their share. A step needs its estimated high end and,
// for an AI step, one row's most on top: its run's hard spend limit
// (services/ai-spend-gate.ts) starts a row only while that row's most still
// fits, so with less it would stop before its last rows. A step that no
// longer fits doesn't start: the setup pauses before it, as at the token's
// cap. Otherwise each AI step's run starts with what is left as its limit and
// an enrichment's run limit is the lower of its own and that (it pauses
// there). The high ends are the estimate's when the setup was applied (a
// later step is priced before the values it reads exist, as if each held a
// few words, so a long value can make it cost more). A step with no price
// (let in by allow_unpriced) runs without a limit: Cubex can't hold it to the
// ceiling, but what it spends counts for the steps after it. Everything is
// read from the record and the runs' usage records, so a restart changes nothing.
import { db } from '../lib/db';
import { micro, microUsdUp, money, type CeilingFigures } from '../lib/cost-ceiling';
import type { SetupStep } from '../lib/setups/spec';
import { actorSpendRefusal } from './token-spend';
import type { SetupEstimate } from './setup-estimate';
import { planOf, type SetupRunRow, type StepRecord } from './setup-run-store';

// highUsd: each step's estimated high end when the setup was applied (0: it
// spends nothing here; null: no known price). rowMostUsd: an AI step's most
// for one row (0 for the rest; missing in a record from before it).
// rowStartUsd: the least a step needs to start one row (an AI step's one row at
// its most, an enrichment's or waterfall's max per row); missing in a record from
// before it, which a ceiling always covered (read as rowMostUsd).
export interface SetupCeiling {
  maxCostUsd: number; allowUnpriced: boolean; highUsd: Array<number | null>; rowMostUsd?: number[];
  rowStartUsd?: number[];
}

// A step of an estimate (a setup's or a column run's) as the ceiling reads it. max_per_row_usd: an enrichment's or a
// waterfall's most for one row (its high end is priced on the rows that pay, while rows counts those reusing a
// found answer too).
interface PricedStep {
  rows: number; high_usd: number | null; row_most_usd: number | null; max_per_row_usd?: number | null; layer: number;
}
const spends = (s: PricedStep): boolean => s.high_usd !== null && s.high_usd > 0;
const needOf = (s: PricedStep): number => s.high_usd! + (s.row_most_usd ?? 0);
export const rowStartOf = (s: PricedStep): number => (!spends(s) ? 0
  : microUsdUp(s.row_most_usd ?? s.max_per_row_usd ?? (s.rows > 0 ? s.high_usd! / s.rows : s.high_usd!)));

// The least the ceiling must hold for what runs first to start (usd), and how many steps share it then (shared): the
// steps of the first layer that spends share it by what each needs (underCeiling below), and each share must hold
// one row of its step, or that step can't start and the setup pauses before anything finishes.
export function minStartOf(steps: PricedStep[]): { usd: number; shared: number } {
  const paid = steps.filter(spends);
  if (!paid.length) return { usd: 0, shared: 0 };
  const first = Math.min(...paid.map(s => s.layer));
  const now = paid.filter(s => s.layer === first);
  const whole = now.reduce((sum, s) => sum + needOf(s), 0);
  return { usd: microUsdUp(Math.max(...now.map(s => rowStartOf(s) * whole / needOf(s)))), shared: now.length };
}

export function setupCeilingOf(e: SetupEstimate, c: { maxCostUsd: number | null; allowUnpriced: boolean })
  : SetupCeiling {
  const priced = (s: SetupEstimate['steps'][number]) => !(s.free || s.sends_requests);
  return {
    maxCostUsd: c.maxCostUsd ?? 0, allowUnpriced: c.allowUnpriced,
    highUsd: e.steps.map(s => (priced(s) ? s.high_usd : 0)),
    rowMostUsd: e.steps.map(s => (!priced(s) || s.high_usd === null ? 0 : s.row_most_usd ?? 0)),
    rowStartUsd: e.steps.map(s => (priced(s) ? rowStartOf(s) : 0)),
  };
}

// What apply_setup's ceiling is checked against: the high ends, one row's most for each AI step, and one row of
// what runs first.
export function setupCeilingFigures(e: SetupEstimate): CeilingFigures {
  const start = minStartOf(e.steps.filter(s => !(s.free || s.sends_requests)));
  return {
    highUsd: e.high_usd, unpriced: e.unpriced, rowMostUsd: e.row_most_usd,
    rowMostSteps: e.steps.filter(s => s.high_usd !== null && (s.row_most_usd ?? 0) > 0).length,
    minStartUsd: start.usd, minStartShared: start.shared,
  };
}

const isCall = (r: SetupRunRow): boolean =>
  db.prepare('SELECT 1 FROM setup_calls WHERE id = ? AND user_id = ?').pluck().get(r.id, r.user_id) === 1;

// What to do once the ceiling ran out (a step that can't start, or a run paused at its share). A setup used again
// and a column run run again carry on where they stopped; a call starts afresh on the items given.
export function afterCeiling(r: SetupRunRow): string {
  if (planOf(r).columns) {
    return 'Stop it, then run the columns again with a higher max_cost_usd (mode "empty" takes the rows it didn\'t '
      + 'fill): the new ceiling counts only what it spends from then on.';
  }
  if (isCall(r)) {
    return 'Stop it (get_run (action setup) then gives what it did), and call again with a higher max_cost_usd for '
      + 'the items it didn\'t finish.';
  }
  return 'Stop the setup, then use it again with a higher max_cost_usd: it carries on where it stopped, and the new '
    + 'ceiling counts only what it spends from then on.';
}

const LIVE = new Set(['pending', 'running', 'paused']);
const floor6 = (usd: number) => Math.floor(usd * 1e6 + 1e-6) / 1e6;

// What a step's run spent, or may still spend while it goes on (its own limit, when it has one).
// An AI run's calls cut off before they answered may be billed: their most counts as spent
// (ai_runs.spend_cut_off_micro, kept only by a run with a limit: services/ai-spend-gate.ts).
function committedUsd(kind: 'ai' | 'http', runId: string): number {
  const billed = (db.prepare(`SELECT ai_cost_usd + provider_cost_usd + enrich_micro / 1e6 FROM run_usage
    WHERE run_id = ?`).pluck().get(runId) as number | undefined) ?? 0;
  const run = (kind === 'ai'
    ? db.prepare('SELECT status, spend_limit_usd AS lim, spend_cut_off_micro AS cut FROM ai_runs WHERE id = ?')
      .get(runId)
    // An enrichment's or (a column run's) a waterfall's run limit.
    : db.prepare(`SELECT status, CASE WHEN json_valid(config) THEN COALESCE(json_extract(config,
        '$.enrichment.spendLimitUsd'), json_extract(config, '$.waterfall.spendLimitUsd')) END AS lim, 0 AS cut
        FROM http_runs WHERE id = ?`).get(runId)) as
    { status: string; lim: number | null; cut: number } | undefined;
  const spent = billed + (run?.cut ?? 0) / 1e6;
  return run && LIVE.has(run.status) && typeof run.lim === 'number' ? Math.max(spent, run.lim) : spent;
}

// A step that pays nothing here (no row to do, or each reusing a found answer) starts with a millionth of a dollar
// as its limit: it takes nothing from the others, and a row that turns out to cost something pauses it (rows that
// cost nothing still go through: an enrichment's found answers, a free AI model's rows).
const NOTHING = 1e-6;

// A ceiling below the worst case of every step (it used to be refused; since 2026-12-15 the setup starts and pauses
// where the ceiling runs out). Nothing is held for later layers, which start only once this one is done (what this
// one leaves unspent is theirs then); the steps of this layer not started yet share what is left by their worst
// cases. A step starts when its share holds one row of it (rowStartUsd), with that share as its limit: an AI run
// starts a row only while the row's most fits, an enrichment or waterfall run pauses there. apply_setup and
// run_columns refuse a ceiling that can't start every step of the first layer that spends (minStartOf).
function underCeiling(
  r: SetupRunRow, i: number, steps: StepRecord[], c: SetupCeiling, need: (j: number) => number,
): { refused: string } | { limitUsd: number | null } {
  if (micro(need(i)) === 0) return { limitUsd: NOTHING };
  const layers = planOf(r).layers;
  let committed = 0;
  const peers: number[] = [];
  for (const [j, st] of steps.entries()) {
    if (j === i) continue;
    if (st.runId && (st.kind === 'ai' || st.kind === 'http')) committed += committedUsd(st.kind, st.runId);
    else if ((st.state === 'waiting' || st.state === 'starting') && layers[j] === layers[i]
      && (c.highUsd[j] ?? 0) > 0) peers.push(j);
  }
  const left = floor6(c.maxCostUsd - committed);
  const whole = need(i) + peers.reduce((sum, j) => sum + need(j), 0);
  const share = whole > 0 ? floor6(left * need(i) / whole) : left;
  const start = c.rowStartUsd?.[i] ?? c.rowMostUsd?.[i] ?? 0;
  if (share > 0 && micro(start) <= micro(share)) return { limitUsd: share };
  const shared = peers.length ? `, ${money(share)} of it for this step beside the others starting now` : '';
  return {
    refused: `the ${money(c.maxCostUsd)} ceiling (max_cost_usd) has ${money(Math.max(left, 0))} left${shared}, less `
      + `than one row of it can cost (up to ${money(start)}). ${afterCeiling(r)}`,
  };
}

// Whether step i may start now, and the limit it starts with (null: none).
// refused: why not; the runner pauses the setup with it.
export function stepGate(r: SetupRunRow, i: number, steps: StepRecord[])
  : { refused: string } | { limitUsd: number | null } {
  const plan = planOf(r);
  // What spends: an AI or enrichment step; a column run's AI, enrichment or waterfall column.
  const step: SetupStep | null = plan.columns ? null : plan.spec.steps[i];
  const spends = step ? step.kind === 'ai' || step.kind === 'enrichment' : plan.columns!.steps[i].kind !== 'http';
  if (!spends) return { limitUsd: null };
  // At the setup's token's spend cap it doesn't start (it would write its placeholders only to pause).
  const capped = actorSpendRefusal(r.user_id, step?.kind === 'enrichment' ? step.maxCostPerRowUsd : null);
  if (capped) return { refused: capped };
  const c = plan.ceiling;
  const high = c?.highUsd[i];
  if (!c || high === null || high === undefined) return { limitUsd: null };
  // What step j needs: its high end, and an AI step's one row at its most.
  const need = (j: number) => (c.highUsd[j] ?? 0) + (c.rowMostUsd?.[j] ?? 0);
  const total = c.highUsd.reduce<number>((sum, _h, j) => sum + need(j), 0);
  if (micro(total) > micro(c.maxCostUsd)) return underCeiling(r, i, steps, c, need);
  let committed = 0;
  for (const [j, st] of steps.entries()) {
    if (j === i) continue;
    if (st.runId && (st.kind === 'ai' || st.kind === 'http')) committed += committedUsd(st.kind, st.runId);
    else if (st.state === 'waiting' || st.state === 'starting') committed += need(j);
  }
  const left = floor6(c.maxCostUsd - committed);
  if (micro(need(i)) === 0) return { limitUsd: left > 0 ? left : NOTHING };
  if (left > 0 && micro(high) + micro(c.rowMostUsd?.[i] ?? 0) <= micro(left)) return { limitUsd: left };
  const most = c.rowMostUsd?.[i] ? `, and its spend limit needs room for one row at its most on top `
    + `(up to ${money(c.rowMostUsd[i])})` : '';
  return {
    refused: `it could cost up to ${money(high)}${most}, and ${money(committed)} of the ${money(c.maxCostUsd)} `
      + `ceiling is spent or held. ${afterCeiling(r)}`,
  };
}
