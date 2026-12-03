// Find businesses on a local business table: one implementation for the app,
// /api/v1 and MCP. The estimate first (a pure read): the Maps search on every
// row of Searches with an Area, and the most it can cost. Then, only when
// asked, the search runs once on every row (rows added by hand get the table's business and country first, as for
// any start of it: local-searches.ts), keeping the businesses found before (keep mode: only businesses Businesses
// never had are added, First seen the day each is added). The start
// carries the most the asker was shown: worked out again, a higher most is
// refused with the new estimate, so Find businesses never spends more than it
// showed. Running again later finds what's new: the same call. A search already going is refused.
// A city table (lib/local/city.ts) searches only the cities with no result yet (never run, failed or skipped): a
// city search buys its emails again whenever it runs. Its estimate is $0 (no business with an email) to the holds,
// and names the cities Google Maps' data doesn't know (a free check, services/local-maps-free.ts).
import { micro, moneyUp } from '../lib/cost-ceiling';
import { busyMessage, sheetFreeWithin } from '../lib/sheet-busy';
import { LOCAL_START_WAIT_MS } from '../lib/constants';
import { nowDate } from '../lib/clock';
import { dayIn } from '../lib/ai-visibility/check';
import { countRows, getSheetColumns } from '../lib/sql-helpers';
import { getColumnTypes } from '../lib/column-types';
import { recallChoices, rerunInput } from '../lib/enrich-run-recall';
import { stampDay } from '../lib/list-day-copy';
import { BUSINESS_COLUMNS as B } from '../lib/local/names';
import { SEARCH_SPEC } from '../lib/local/spec';
import { CITY_TOOL, mostOf } from '../lib/local/city';
import { cityText } from '../lib/local/regions';
import { newestColumnRun } from './enrich-column';
import { rerunEnrichmentColumn } from './enrich-rerun';
import { startEnrichmentRun } from './enrich-run-start';
import { sheetLive } from './social-store';
import type { LocalRecord } from './local-store';
import { citiesToSearch } from './local-find-cities';
import type { RunFail } from './run-shared';

// A city table's: businessesUpTo null (every business, those without an email free), emailsUpTo the businesses
// with an email the searches buy at most (mostPerCity each), unknownCities the ones Google Maps' data lacks.
export interface FindBusinessesEstimate {
  mode: LocalRecord['mode']; column: string; searches: number; businessesUpTo: number | null; lowUsd: number;
  highUsd: number; priceKnown: boolean; emailsUpTo: number | null; mostPerCity: number | null;
  unknownCities: string[];
}
export type FindBusinessesFail = RunFail & { estimate?: FindBusinessesEstimate };

const ALL = { mode: 'all' as const, status: 'any' as const, test: null, rowIndexes: null };
// A city table's: the cities with no result yet.
const NOT_SEARCHED = { mode: 'all' as const, status: 'no_result' as const, test: null, rowIndexes: null };
const rowsOf = (r: LocalRecord) => (r.mode === 'cities' ? NOT_SEARCHED : ALL);
const bad = (message: string): RunFail => ({ fail: 'bad_request', message });
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

// The Searches column adding rows to Businesses (its own Maps search first), found by what fills it, not by its
// name, so a renamed column still searches; or why Find businesses can't run.
function searchColumn(userId: string, r: LocalRecord): string | RunFail {
  const searches = r.searches_sheet_id;
  if (!sheetLive(userId, searches)) return bad('This table no longer has its Searches sheet.');
  if (!sheetLive(userId, r.businesses_sheet_id)) return bad('This table no longer has its Businesses sheet.');
  const types = getColumnTypes(searches, userId);
  const lists = getSheetColumns(searches, userId).flatMap(column => {
    if (types[column] !== 'enrich-status') return [];
    const e = newestColumnRun(searches, userId, column)?.config.enrichment;
    return e?.list?.destSheetId === r.businesses_sheet_id ? [{ column, toolId: e.toolId }] : [];
  });
  const tool = r.mode === 'cities' ? CITY_TOOL : SEARCH_SPEC.toolId;
  const column = (lists.find(l => l.toolId === tool) ?? lists[0])?.column;
  if (!column) return bad('Searches has no column that adds businesses any more.');
  const run = newestColumnRun(searches, userId, column)!;
  if (run.active) {
    return { fail: 'conflict', message: run.status === 'paused'
      ? `"${column}" is paused: resume or cancel it in Searches, then find businesses again.`
      : `"${column}" is still searching: find businesses again once it's done.` };
  }
  if (countRows(searches, userId) === 0) {
    return bad(`Searches has no rows: add ${r.mode === 'cities' ? 'a city' : 'an area'} to search.`);
  }
  return column;
}

// checkCities: name the cities Google Maps' data lacks (a free dry run); the start, which only needs the most, skips
// it.
export async function estimateFindBusinesses(userId: string, r: LocalRecord, checkCities = true):
  Promise<{ ok: FindBusinessesEstimate } | RunFail> {
  const column = searchColumn(userId, r);
  if (typeof column !== 'string') return column;
  const out = await rerunEnrichmentColumn(userId, r.searches_sheet_id, {
    column, rows: rowsOf(r), estimateOnly: true, spendLimitUsd: null, rowGeneration: null, callAgain: true,
  });
  if ('fail' in out) return out;
  if (!('estimate' in out.ok)) return bad(`"${column}" can't be priced now.`);
  const e = out.ok.estimate;
  const base = { mode: r.mode, column, searches: e.rows, highUsd: round6(e.highUsd), priceKnown: e.priceKnown };
  if (r.mode !== 'cities') {
    return { ok: { ...base, businessesUpTo: e.addsRowsTo?.addUpTo ?? 0, lowUsd: round6(e.lowUsd), emailsUpTo: null,
      mostPerCity: null, unknownCities: [] } };
  }
  const most = mostOf(recallChoices(newestColumnRun(r.searches_sheet_id, userId, column)!.config, column).inputs);
  const unknown = e.rows > 0 && checkCities ? await citiesToSearch(userId, r, column) : [];
  // Nothing is paid for a city with no business with an email; the holds are the most.
  return { ok: { ...base, businessesUpTo: null, lowUsd: 0, emailsUpTo: most === null ? null : most * e.rows,
    mostPerCity: most, unknownCities: unknown.map(cityText) } };
}

// maxCostUsd: the most the asker was shown (the estimate's highUsd). timeZone: the asker's, for First seen's day
// (null: UTC). refuse: an agent's start before the search begins (its run-start window).
export async function startFindBusinesses(userId: string, r: LocalRecord,
  opts: { maxCostUsd: number; timeZone?: string | null; refuse?: () => string | null }):
  Promise<{ ok: { day: string; run_id: string; estimate: FindBusinessesEstimate } } | FindBusinessesFail> {
  const est = await estimateFindBusinesses(userId, r, false);
  if ('fail' in est) return est;
  if (!est.ok.priceKnown) {
    return bad("treg doesn't say what a search costs now, so Find businesses can't keep to a most. Try again later.");
  }
  if (r.mode === 'cities' && est.ok.searches === 0) {
    return bad('Every city on Searches was searched already. Add a city row to search it, or rerun a city in '
      + `"${est.ok.column}" to search it again (its businesses with an email are bought again).`);
  }
  const sent = Number.isFinite(opts.maxCostUsd) ? opts.maxCostUsd : 0;
  if (micro(est.ok.highUsd) > micro(sent)) {
    return { fail: 'over_ceiling', estimate: est.ok, message: `Finding businesses could now cost up to `
      + `${moneyUp(est.ok.highUsd)}, more than the ${moneyUp(sent)} it was sent. Nothing was searched: confirm the `
      + 'new most to find businesses.' };
  }
  const refused = opts.refuse?.() ?? null;
  if (refused) return { fail: 'forbidden', message: refused };
  // A start just before this one (its create, another tab) may still hold the sheet while it sets up its rows.
  const busy = await sheetFreeWithin(r.searches_sheet_id, LOCAL_START_WAIT_MS);
  if (busy) return { fail: 'conflict', message: busyMessage(busy) };
  const today = dayIn(nowDate().toISOString().replace('T', ' ').slice(0, 19), opts.timeZone ?? null);
  const column = est.ok.column;
  const recalled = recallChoices(newestColumnRun(r.searches_sheet_id, userId, column)!.config, column);
  const input = rerunInput(recalled, rowsOf(r), est.ok.highUsd);
  const list = input.list!;
  // First seen: the day each business is added, in the asker's time zone; the businesses found before stay. Rows
  // added by hand get the table's business and country before the search seeds them (services/local-searches.ts).
  const job = { toolId: input.toolId, keep: true };
  input.list = { ...list, copy: stampDay(list.copy, B.firstSeen, { day: opts.timeZone ?? null }, job), keep: true };
  const started = await startEnrichmentRun(userId, r.searches_sheet_id, { ...input, noReuse: true })
    .catch((error: Error): RunFail => ({ fail: 'upstream', message: error.message }));
  if ('fail' in started) return started;
  return { ok: { day: today, run_id: started.ok.runId, estimate: est.ok } };
}
