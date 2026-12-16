// What using a setup on a sheet could cost, step by step, before anything
// starts (a pure read). AI steps are priced by the AI estimate and enrichments
// by treg's prices, on the rows the setup takes; HTTP API steps send a request
// a row and cost nothing here; clean and formula steps are free. A later step
// can't see the values earlier steps will write: an AI prompt reading them is
// priced as if each held a few words (so a long value makes it cost more),
// and a rule reading them (or a clean, formula or lookup column of the sheet
// worked out from them) is left out, so every row counts. An AI step also
// says one row's most (row_most_usd), which its run's spend limit keeps room
// for: a ceiling must cover that on top of the high ends. A step carrying
// a column of the sheet on is priced on the rows it hasn't done, with the
// column's own settings (setup-estimate-again.ts). A setup call's items are
// priced the same way without a sheet (from: EstimateRowsFrom with items).
import { COLUMN_REF_PATTERN } from '../lib/prompt';
import { resolveAiConcurrency } from '../lib/ai-model-resolve';
import { ruleColumns } from '../lib/run-condition';
import { columnLookup } from '../lib/setups/refs';
import { mainColumn, stepColumns, type AiStep, type SetupSpec, type StepKind } from '../lib/setups/spec';
import type { SheetColumnStep, StepMode } from '../lib/setups/again';
import type { SearchOptions } from '../lib/web-search-options';
import { estimateAiRun } from './run-estimate';
import type { EstimateRowsFrom } from './run-estimate-rows';
import { fixedInputs } from '../lib/enrich-estimate-input';
import { estimateEnrichment } from './enrich-setup';
import { estimateAgain } from './setup-estimate-again';
import { microUsdUp, roundUsd, roundUsdUp } from '../lib/cost-ceiling';
import { derivedGraph } from '../lib/derived-loops';

export interface StepEstimate {
  column: string; kind: StepKind; layer: number; mode: StepMode;
  rows: number;
  // A range in dollars; null when it costs nothing here (free, or an HTTP API's own bill) or has no price.
  low_usd: number | null; high_usd: number | null;
  // An AI step's most for one row, which its run's spend limit keeps room for (run-estimate.ts); else null.
  row_most_usd: number | null;
  // An enrichment step's most for one row (its run limit is never under it): the least its share of a max_cost_usd
  // must hold to start. Only on enrichment steps with a price.
  max_per_row_usd?: number;
  sends_requests: boolean; free: boolean;
  note: string | null;
}
export interface SetupEstimate {
  rows: number; low_usd: number; high_usd: number;
  // One row's most for each priced AI step, summed: what the ceiling holds on top of high_usd.
  row_most_usd: number;
  unpriced: string[];  // steps that cost something no price is known for
  steps: StepEstimate[];
}

const EARLIER_VALUE = 'a value an earlier step writes';
// A low end to the nearest, a high end up (lib/cost-ceiling.ts says why).
export const round = roundUsd;
export const roundUp = roundUsdUp;
// Rounded up, so the room kept is never less than the run's spend limit asks for.
export const rowMostOf = (e: { row_most_usd: number | null }) =>
  (e.row_most_usd === null ? null : microUsdUp(e.row_most_usd));

// What a setup changes: the columns its steps write, and the sheet's clean, formula and lookup columns worked out
// from them (they follow on their own). A call's items have no sheet: only what the steps write.
function changedBy(userId: string, sheetId: string | null, made: string[]): string[] {
  if (sheetId === null) return made;
  const out = new Set(made);
  const derived = derivedGraph(sheetId, userId);
  for (let grew = true; grew;) {
    grew = false;
    for (const [column, inputs] of derived) {
      if (!out.has(column) && inputs.some(c => out.has(c))) { out.add(column); grew = true; }
    }
  }
  return [...out];
}

// A rule reading a column the setup changes (made new, carried on, or worked out from one) is left out: those
// values will change.
export async function aiEstimate(
  userId: string, from: EstimateRowsFrom, s: AiStep, sheetColumns: string[], made: string[],
  rowIndexes: number[] | null, changes: string[] = made,
) {
  const later = columnLookup(made);
  const prompt = s.prompt.replace(COLUMN_REF_PATTERN, (full, token: string) =>
    (later.prompt(token) !== undefined ? EARLIER_VALUE : full));
  const ruleOk = !s.runIf || ruleColumns(s.runIf).every(c => sheetColumns.includes(c) && !changes.includes(c));
  return estimateAiRun(userId, {
    ...from, prompt, systemPrompt: s.systemPrompt ?? undefined, model: s.model ?? undefined,
    useOpenRouterWebSearch: s.webSearch, useWebFetch: s.webFetch, outputColumns: s.outputColumns ?? undefined,
    maxChars: s.maxChars, targetRowIndexes: rowIndexes ?? undefined, search: s.search as SearchOptions | null,
    runIf: ruleOk ? s.runIf : null, concurrency: resolveAiConcurrency(s.concurrency ?? undefined, from.sheetId, userId),
    // History is found by the prompt as the step's start stores it, not the one rewritten for pricing.
    fetchLimits: s.fetchLimits, historyColumn: mainColumn(s), historyPrompt: s.prompt,
  });
}

export async function estimateSetup(
  userId: string, from: EstimateRowsFrom, plan: { spec: SetupSpec; layers: number[]; modes: StepMode[] },
  sheetColumns: string[], rows: number, rowIndexes: number[] | null, existing: SheetColumnStep[],
): Promise<SetupEstimate> {
  const made = plan.spec.steps.flatMap(stepColumns);
  const steps: StepEstimate[] = [];
  const { sheetId } = from;
  const changes = changedBy(userId, sheetId, made);
  for (const [i, s] of plan.spec.steps.entries()) {
    const base = { column: mainColumn(s), kind: s.kind, layer: plan.layers[i] + 1, mode: plan.modes[i], rows,
      note: null, low_usd: null, high_usd: null, row_most_usd: null, sends_requests: false, free: false };
    const own = plan.modes[i] === 'again' ? existing.find(c => c.columns[0] === base.column)?.step : undefined;
    // Carrying a column on needs the sheet that has it (a call's items have none: every step is new there).
    if (own && sheetId !== null) {
      steps.push(await estimateAgain(userId, sheetId, own, base, { sheetColumns, made, changes, rowIndexes }));
      continue;
    }
    if (s.kind === 'clean' || s.kind === 'formula') { steps.push({ ...base, free: true }); continue; }
    if (s.kind === 'http') {
      steps.push({ ...base, sends_requests: true, note: 'Sends one request a row to its API.' });
      continue;
    }
    if (s.kind === 'enrichment') {
      const out = await estimateEnrichment(userId, {
        toolId: s.toolId, rows, preset: s.preset, given: Object.keys(s.inputs).sort(), skip: s.skipProviders,
        order: s.providerOrder, stopAtFirst: s.stopAtFirst, maxCostPerRowUsd: s.maxCostPerRowUsd, limit: null,
        providers: s.providers, checkProviders: s.checkProviders, list: null, fixed: fixedInputs(s.inputs),
      });
      if (!('ok' in out)) steps.push({ ...base, note: out.message });
      else if (!out.ok.priceKnown) steps.push({ ...base, note: 'Billed by the provider on your own key.' });
      else {
        const { lowUsd, highUsd, perRowHighUsd } = out.ok.estimate;
        steps.push({ ...base, low_usd: round(lowUsd), high_usd: roundUp(highUsd), max_per_row_usd: perRowHighUsd });
      }
      continue;
    }
    const out = await aiEstimate(userId, from, s, sheetColumns, made, rowIndexes, changes);
    if ('fail' in out) { steps.push({ ...base, note: out.message }); continue; }
    const cost = out.ok.estimated_cost_usd;
    steps.push({
      ...base, rows: out.ok.rows_to_process, low_usd: cost ? round(cost.low) : null,
      high_usd: cost ? roundUp(cost.high) : null, row_most_usd: cost ? rowMostOf(out.ok) : null,
      note: [cost ? null : 'No price is known for its model.', out.fetchNote].filter(Boolean).join(' ') || null,
    });
  }
  const priced = steps.filter(s => s.low_usd !== null);
  return {
    rows, steps,
    row_most_usd: microUsdUp(priced.reduce((n, s) => n + (s.row_most_usd ?? 0), 0)),
    low_usd: round(priced.reduce((n, s) => n + s.low_usd!, 0)),
    high_usd: roundUp(priced.reduce((n, s) => n + s.high_usd!, 0)),
    unpriced: steps.filter(s => s.low_usd === null && !s.free && !s.sends_requests).map(s => s.column),
  };
}
