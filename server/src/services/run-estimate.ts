// Over 200 lines: one AI estimate, priced as a run's rows and its spend limit price them.
// estimate_only (dry-run cost) for run_ai_column / run_http_enrichment. PURE
// READ — no columns, placeholders, drafts, runs, or DB writes of any kind (risk
// A1: never call startAiRun/startHttpRun from here). Returns a priced RANGE for
// AI (an honest low/high, "actual depends on usage"),
// web search and fetch fees included. HTTP's estimate: run-estimate-http.ts.
import { AI_ESTIMATE_DEFAULT_OUTPUT_TOKENS_LOW, AI_ESTIMATE_DEFAULT_OUTPUT_TOKENS_HIGH } from '../lib/constants-ai';
import { processPromptTemplate } from '../lib/prompt';
import { FETCH_NO_SITE_NOTE, fetchFindsNoSite } from '../lib/ai-web-tools';
import { resolveAiModel } from '../lib/ai-model-resolve';
import { modelProblem } from '../lib/ai-model-check';
import { fetchModels } from '../lib/openrouter';
import { parseTokenPrice, estimateTokens, average, rowCostUsd, roundUsd, roundUsdUp } from '../lib/ai-cost';
import { priceModelId, rowPricesOf } from '../lib/ai-spend-limit';
import { rowMostUsd } from './run-estimate-most';
import { buildMultiOutputInstruction, type OutputColumnSpec } from '../lib/ai-multi-output';
import { proseSystemMessage } from '../lib/ai-web-tools';
import { webFeesPerRow, webInputTokensPerRow, type Range, type WebTools } from '../lib/ai-web-cost';
import type { SearchOptions } from '../lib/web-search-options';
import { estimateRows, type EstimateRowsFrom } from './run-estimate-rows';
import { ranOnOwnKey, tokenHistory, type HistoryFrom } from './ai-token-history';
import { estimateWebWork, fetchPriceNote, webNote, webSearchEstimate } from './run-estimate-web';
import { inFlightFor } from './ai-in-flight';
import type { InFlight } from '../lib/ai-in-flight';
import type { FetchLimits } from '../lib/web-fetch-options';

// sheetId (EstimateRowsFrom): the sheet whose rows it prices, or null with `items`, a setup call's items priced
// without a sheet (setup-call-estimate.ts).
export type AiEstimateInput = AiEstimateSettings & EstimateRowsFrom;
interface AiEstimateSettings {
  prompt: string;
  systemPrompt?: string;
  model?: string;
  useOpenRouterWebSearch?: boolean;
  useWebFetch?: boolean;
  outputColumns?: OutputColumnSpec[];
  maxChars: number | null;
  targetRowIndexes?: number[];
  search?: SearchOptions | null;
  runIf?: string | null;
  concurrency: number;            // resolved: explicit, else the sheet's default
  // The column the run fills as its runs name it ("<name> (Output)", or "(Status)" with output columns): its own
  // runs' token history comes first (ai-token-history.ts).
  historyColumn?: string | null;
  // The prompt its runs and previews are found by, as a start stores it, when `prompt` was rewritten for pricing
  // (a setup's step reading a column an earlier step writes); else `prompt`.
  historyPrompt?: string;
  fetchLimits?: FetchLimits;      // web fetch limits (lib/web-fetch-options.ts)
}

export interface AiEstimate {
  rows_to_process: number;
  // With an "Only run if" rule: the rule as stored, and the rows it keeps out
  // (they cost nothing and aren't in rows_to_process).
  run_if?: string;
  rows_skipped_by_rule?: number;
  model: string | null;
  pricing_available: boolean;
  // Tokens plus web fees.
  estimated_cost_usd: Range | null;
  per_row_usd: Range | null;
  // The most one row can cost as the run's spend limit counts it before the row
  // starts (its prompt at a token a byte, all the output it may write: the
  // sampled row with the longest prompt). A limit needs room for one more row
  // than it spends, so max_cost_usd must cover estimated_cost_usd.high plus
  // this. null: no listed price.
  row_most_usd: number | null;
  // Web search and fetch fees alone, for the whole run; null without web tools.
  web_fees_usd: Range | null;
  // With web search: the engine it runs on, its price, searches a row
  // (run-estimate-web.ts). null without web search.
  web_search: ReturnType<typeof webSearchEstimate>;
  // 'measured': the search price is unknown, so the cost is what your past
  // runs with the same settings really cost per row.
  basis: 'history' | 'heuristic-no-history' | 'measured';
  // What the run holds on OpenRouter's in-flight budget at its concurrency
  // (lib/ai-in-flight.ts), with a warning when that passes what the key has.
  in_flight?: InFlight;
  // The latest run on this model ran on the user's own provider key (BYOK):
  // the provider bills that key, OpenRouter only its fee.
  own_provider_key?: true;
  assumptions: {
    avg_input_tokens: number;
    // Per row, with what the web tools read added in.
    input_tokens: Range;
    output_tokens: Range;
    sampled_rows: number;
    history_rows: number;
    // Which runs the output size came from (null: none, a default): this column's own runs, runs of the same
    // prompt, previews of it, or every run on the model.
    history_from: HistoryFrom | null;
  };
  note: string;
}

const HISTORY_WORDS: Record<HistoryFrom, string> = {
  column: 'your past runs of this column', prompt: 'your past runs of this prompt on this model',
  preview: 'your previews of this prompt on this model', model: 'your past runs on this model',
};

// fetchNote: for the column menu's and a setup's estimates, which show no note of their own when a cost is known:
// the web fetch fee is a guess (run-estimate-web.ts fetchPriceNote); null when it isn't.
export type AiEstimateOutcome =
  | { fail: 'not_found' | 'bad_request' | 'no_rows'; message: string }
  | { ok: AiEstimate; fetchNote: string | null };

export async function estimateAiRun(userId: string, input: AiEstimateInput): Promise<AiEstimateOutcome> {
  // The rows, after the checks a start makes (the prompt's columns, the rule): run-estimate-rows.ts.
  const rows = await estimateRows(userId, input);
  if ('fail' in rows) return rows;
  const { columns, rule, count, sample, skipped } = rows;
  if (count === 0) {
    return { fail: 'no_rows', message: rule ? 'No rows pass the "Only run if" rule.' : 'No rows to process.' };
  }

  // Input tokens: render the prompt against sampled rows (+ system prompt, + a
  // structured run's JSON instruction) and average. Free — no API calls.
  const web: WebTools = { search: !!input.useOpenRouterWebSearch, fetch: !!input.useWebFetch };
  const usesWeb = web.search || web.fetch;
  // The system message a row sends: a structured run's system prompt as it is, a prose run's with the web
  // note when it has web tools (lib/ai-web-tools.ts proseSystemMessage, which the runner sends).
  const system = input.outputColumns ? input.systemPrompt : proseSystemMessage(input.systemPrompt, usesWeb);
  const sysTokens = system ? estimateTokens(system) : 0;
  const instructionTokens = input.outputColumns
    ? estimateTokens(buildMultiOutputInstruction(input.outputColumns, { withSources: usesWeb })) : 0;
  const fixedTokens = sysTokens + instructionTokens;
  const perRowInput = sample.map(d => estimateTokens(processPromptTemplate(input.prompt, d, columns)) + fixedTokens);
  const avgInputTokens = Math.round(average(perRowInput) ?? estimateTokens(input.prompt) + fixedTokens);

  const model = resolveAiModel(input.model, input.sheetId, userId);
  const gone = model ? await modelProblem(model, 'Choose another model.') : null;
  if (gone) return { fail: 'bad_request', message: gone };
  // The engine the searches would run on and its price: the plan a run would
  // store. Refused the same way a run would be (a cap that can't hold).
  const webEst = await estimateWebWork(userId, model, web, input.search, input.fetchLimits);
  if ('error' in webEst) return { fail: 'bad_request', message: webEst.error };
  const w = webEst.ok;
  const history = model ? tokenHistory(userId, model, web, w.plan?.used ?? null, {
    sheetId: input.sheetId, column: input.historyColumn ?? null, prompt: input.historyPrompt ?? input.prompt,
    systemPrompt: input.systemPrompt, outputs: input.outputColumns?.length ?? 0,
  }, input.fetchLimits ?? null) : null;
  const out = history?.output ?? {
    range: { low: AI_ESTIMATE_DEFAULT_OUTPUT_TOKENS_LOW, high: AI_ESTIMATE_DEFAULT_OUTPUT_TOKENS_HIGH }, historyRows: 0,
    basis: 'heuristic-no-history' as const, from: null,
  };
  // What the web tools read lands in the prompt: past rows with the same tools
  // measured it (never less than this prompt alone, which can outgrow theirs);
  // otherwise the heuristic on top of this prompt.
  const extra = usesWeb && !history?.webInput ? webInputTokensPerRow(w.work) : { low: 0, high: 0 };
  const inputTokens: Range = history?.webInput
    ? { low: Math.max(history.webInput.low, avgInputTokens), high: Math.max(history.webInput.high, avgInputTokens) }
    : { low: avgInputTokens + extra.low, high: avgInputTokens + extra.high };
  const fees = usesWeb ? webFeesPerRow(w.work) : null;

  // Pricing: stale cache is fine for a cost hint. Missing model / fetch failure
  // -> pricing_available:false, cost null (never a hard error — the estimate is
  // advisory).
  // A routing variant (":nitro", a preset) is priced as its model, as the run's spend limit prices it; a
  // negative listed price (one that varies) is no price.
  let pricingAvailable = false;
  let row: Range | null = null;
  let rowMost: number | null = null;
  if (model) {
    const result = await fetchModels(Date.now());
    const models = result.ok ? result.models : result.stale;
    const m = models?.find(x => x.id === priceModelId(model));
    const prices = m ? rowPricesOf(m.pricing) : null;
    if (prices) {
      pricingAvailable = true;
      const p = prices.prompt, c = parseTokenPrice(m!.pricing.completion);
      row = {
        low: rowCostUsd(inputTokens.low, out.range.low, p, c) + (fees?.low ?? 0),
        high: rowCostUsd(inputTokens.high, out.range.high, p, c) + (fees?.high ?? 0),
      };
      rowMost = rowMostUsd(prices, model, input, w.plan, sample, columns);
    }
  }
  // A search price Cubex doesn't know (some providers' own search) would leave
  // the search fees out: what your runs with these settings cost is closer.
  let basis: AiEstimate['basis'] = out.basis;
  if (w.plan && w.plan.pricePerSearch === null && w.measuredCostPerRow) {
    row = w.measuredCostPerRow;
    pricingAvailable = true;
    basis = 'measured';
  }
  // A low end to the nearest, a high end up: the high end is what max_cost_usd is checked against and what a column
  // run's or a setup's step limit is sized from, so the figure shown and the figure checked are one number, never
  // less than the run could cost (lib/ai-cost.ts roundUsdUp).
  const range = (r: Range, n = 1): Range => ({ low: roundUsd(r.low * n), high: roundUsdUp(r.high * n) });
  const perRow = row ? range(row) : null;
  const cost = row ? range(row, count) : null;

  const notes: string[] = ['Estimate only — actual cost depends on real token usage.'];
  if (out.basis === 'heuristic-no-history') {
    notes.push('No token history for this model yet; output size is a rough default. Run preview_rows for a measured per-row cost.');
  } else {
    notes.push(`Output size estimated from ${HISTORY_WORDS[out.from ?? 'model']}. `
      + 'Run preview_rows for exact measured cost.');
  }
  if (!model) notes.push('No model resolved — set a model to price this run.');
  else if (!pricingAvailable) notes.push('OpenRouter pricing was unavailable; row count is exact, cost is not shown.');
  if (fees) notes.push(webNote(w, fees, !!history?.webInput));
  if (web.fetch && fetchFindsNoSite(input.prompt, sample)) notes.push(FETCH_NO_SITE_NOTE);
  // Shown on the user's own provider key too: a row the key can't serve falls
  // back to OpenRouter's credits, and those rows have been refused with 402.
  const ownKey = !!model && ranOnOwnKey(userId, model);
  if (ownKey) {
    notes.push('Your latest run on this model ran on your own provider key (BYOK): estimated_cost_usd is what that '
      + 'provider bills your key at its list price, and OpenRouter charges only its BYOK fee (cost_usd, often $0).');
  }
  const inFlight = pricingAvailable
    ? await inFlightFor(userId, model, inputTokens.high, input.maxChars, input.concurrency, ownKey,
      !!input.outputColumns) : null;
  if (inFlight?.warning) notes.push(inFlight.warning);

  return {
    ok: {
      rows_to_process: count,
      ...(rule ? { run_if: rule.rule, rows_skipped_by_rule: skipped } : {}),
      model,
      pricing_available: pricingAvailable,
      estimated_cost_usd: cost,
      per_row_usd: perRow,
      row_most_usd: rowMost,
      web_fees_usd: fees ? range(fees, count) : null,
      web_search: webSearchEstimate(w),
      basis,
      ...(inFlight ? { in_flight: inFlight } : {}),
      ...(ownKey ? { own_provider_key: true as const } : {}),
      assumptions: {
        avg_input_tokens: avgInputTokens,
        input_tokens: inputTokens,
        output_tokens: out.range,
        sampled_rows: sample.length,
        history_rows: out.historyRows,
        history_from: out.from,
      },
      note: notes.join(' '),
    },
    fetchNote: web.fetch ? fetchPriceNote(w) : null,
  };
}
