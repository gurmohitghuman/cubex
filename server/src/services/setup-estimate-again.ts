// What carrying a column of the sheet on would take (setup-estimate.ts): the
// rows its run would take (an AI column's empty rows, an HTTP API column's
// missing rows, an enrichment's rows not enriched yet; of the test rows, in a
// test; a row its rule kept out only if the rule passes on it now), priced
// with the column's own settings. A rule reading what another step changes
// will pass on other rows once that step has run: counted as if it passed on
// every row the column hasn't done, as a new step's is. A clean or formula
// column is free: it follows its columns, or it's filled again. A pure read.
import { ruleColumns } from '../lib/run-condition';
import { mainColumn, stepColumns, type SetupStep } from '../lib/setups/spec';
import { countRerunTargets, httpCellMissing } from './rerun-targets';
import { resolveRerunTargets } from './ai-rerun-modes';
import { rerunEnrichmentColumn } from './enrich-rerun';
import { columnRunNow, derivedFollows } from './setup-step-again';
import { storedRule } from './run-rule';
import { aiEstimate, round, roundUp, rowMostOf, type StepEstimate } from './setup-estimate';

const DONE = 'Every row is done already: nothing to run.';
const RUN_NOW = {
  active: 'A run on it is working now: it carries on once that run ends.',
  paused: 'A run on it is paused: resume or stop it first, or the setup stops at this step.',
} as const;
const notes = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' ') || null;

// Whether the step's "Only run if" (an enrichment's older conditions too) reads a column the setup changes, other
// than its own (its rows are picked before it writes them).
function ruleMoves(s: SetupStep, changes: string[]): boolean {
  if (s.kind === 'clean' || s.kind === 'formula') return false;
  const reads = [...(s.runIf ? ruleColumns(s.runIf) : []),
    ...(s.kind === 'enrichment' ? s.conditions.map(c => c.column) : [])];
  const mine = new Set(stepColumns(s));
  return reads.some(c => !mine.has(c) && changes.includes(c));
}

export async function estimateAgain(
  userId: string, sheetId: string, own: SetupStep, base: StepEstimate,
  ctx: { sheetColumns: string[]; made: string[]; changes: string[]; rowIndexes: number[] | null },
): Promise<StepEstimate> {
  const main = mainColumn(own);
  const scope = ctx.rowIndexes ? { withinRows: ctx.rowIndexes } : {};
  const nothing: StepEstimate = { ...base, rows: 0, low_usd: 0, high_usd: 0, note: DONE };
  if (own.kind === 'clean' || own.kind === 'formula') {
    return { ...base, free: true, note: derivedFollows(sheetId, userId, own.kind, main)
      ? 'Follows its columns: works out the new and changed rows.' : 'Fills every row again.' };
  }
  const runNow = columnRunNow(sheetId, userId, own.kind === 'ai' ? 'ai' : 'http', main);
  const running = runNow ? RUN_NOW[runNow] : null;
  // A rule that moves keeps no row out: every row it kept out counts.
  const moves = ruleMoves(own, ctx.changes);
  const rule = moves ? null : storedRule(sheetId, userId, own.runIf);
  const keptOut = rule && 'ok' in rule ? rule.ok : null;
  if (own.kind === 'http') {
    const rows = await countRerunTargets(sheetId, userId, main, httpCellMissing, scope, keptOut);
    if (!rows) return nothing;
    return { ...base, rows, sends_requests: true, note: notes('Sends one request a row it hasn\'t done.', running) };
  }
  if (own.kind === 'enrichment') {
    const out = await rerunEnrichmentColumn(userId, sheetId, {
      column: main, estimateOnly: true, spendLimitUsd: null, rowGeneration: null,
      rows: ctx.rowIndexes
        ? { mode: 'selected', status: 'not_enriched', test: null, rowIndexes: ctx.rowIndexes }
        : { mode: 'all', status: 'not_enriched', test: null, rowIndexes: null },
    }, { ignoreRule: moves });
    if ('fail' in out) return out.nothingToRun ? nothing : { ...base, note: out.message };
    if (!('estimate' in out.ok)) return { ...base, note: 'It couldn\'t be priced.' };
    const e = out.ok.estimate;
    if (!e.rows) return nothing;
    if (!e.priceKnown) {
      return { ...base, rows: e.rows, note: notes('Billed by the provider on your own key.', running) };
    }
    return {
      ...base, rows: e.rows, low_usd: round(e.lowUsd), high_usd: roundUp(e.highUsd),
      ...(e.maxCostPerRowUsd !== null ? { max_per_row_usd: e.maxCostPerRowUsd } : {}), note: notes(running),
    };
  }
  const targets = await resolveRerunTargets(sheetId, userId, main, 'empty', scope, keptOut);
  if (!targets.length) return nothing;
  const out = await aiEstimate(userId, { sheetId }, own, ctx.sheetColumns, ctx.made, targets, ctx.changes);
  if ('fail' in out) return out.fail === 'no_rows' ? nothing : { ...base, rows: targets.length, note: out.message };
  const cost = out.ok.estimated_cost_usd;
  return {
    ...base, rows: out.ok.rows_to_process, low_usd: cost ? round(cost.low) : null,
    high_usd: cost ? roundUp(cost.high) : null, row_most_usd: cost ? rowMostOf(out.ok) : null,
    note: notes(!cost && 'No price is known for its model.', out.fetchNote, running),
  };
}
