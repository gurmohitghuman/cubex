// Local business tables for agents: the answers /api/v1 and the MCP tool give
// (snake_case), over the same services as the app. Find businesses is paid: it
// takes the token's run-start slot and stops at its spend cap; it's an estimate
// unless estimate_only is false, and then needs max_cost_usd (the estimate's
// high_usd), so it never spends more than the estimate showed.
import { localInputOf } from '../lib/local/input';
import { timeZoneOf } from '../lib/ai-visibility/check';
import { usdLimitOf } from '../lib/cost-ceiling';
import { createLocalTable } from './local-create';
import { estimateFindBusinesses, startFindBusinesses, type FindBusinessesEstimate } from './local-find';
import { loadLocal, localView } from './local-store';
import { spendCapRefusal } from './token-spend';
import { startRefusalMessage, takeRunStart, type RunFail } from './run-shared';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const bad = (message: string): RunFail => ({ fail: 'bad_request', message });
const notFound: RunFail = { fail: 'not_found', message: 'Local business table not found' };
const idOf = (v: unknown) => (typeof v === 'string' ? v : '');

export const FIND_NEXT = 'Nothing was searched yet. local_businesses action "find_businesses" gives the estimate; '
  + 'with estimate_only false and its high_usd as max_cost_usd, every row of Searches with an Area searches '
  + 'Google Maps.';
export const FIND_NEXT_CITIES = 'Nothing was searched yet. local_businesses action "find_businesses" gives the '
  + 'estimate; with estimate_only false and its high_usd as max_cost_usd, each city of Searches not searched yet '
  + 'starts a search for every business of its category. Results come minutes later; what isn\'t used of the '
  + 'hold comes back.';
export const RESEARCH_NEXT = 'Follow the run with get_run (action status, run_type enrichment). The businesses land '
  + 'in Businesses; then run the steps\' columns with run_columns, on the Matches view\'s rows when it has filters. '
  + 'Facebook page, Instagram account and Meta ads are priced only on rows with a link before Contacts runs: leave '
  + 'max_cost_usd out, give it room, or run Contacts first and those in a second run_columns.';

export async function agentCreateLocal(userId: string, body: unknown) {
  const b = isObj(body) ? { ...body } : {};
  delete b.action;
  const input = localInputOf(b, 'v1');
  if ('error' in input) return bad(input.error);
  const made = await createLocalTable(userId, input.ok);
  if ('fail' in made) return made;
  const rec = loadLocal(userId, made.ok.id);
  if (!rec) return notFound;
  return { ok: { ...localView(rec), table_name: made.ok.tableName, areas: input.ok.areas,
    ...(rec.mode === 'cities' ? { most_per_city: input.ok.mostPerCity } : {}),
    next: rec.mode === 'cities' ? FIND_NEXT_CITIES : FIND_NEXT } };
}

export function agentGetLocal(userId: string, id: unknown) {
  const rec = loadLocal(userId, idOf(id));
  return rec ? { ok: localView(rec) as unknown as Json } : notFound;
}

// A city table's: emails_up_to (businesses_up_to is null: every business, those without an email free), the most
// a city, and the cities Google Maps' data doesn't know (their searches would fail, free).
const estimateJson = (e: FindBusinessesEstimate) => ({
  mode: e.mode, column: e.column, searches: e.searches, businesses_up_to: e.businessesUpTo, low_usd: e.lowUsd,
  high_usd: e.highUsd, price_known: e.priceKnown,
  ...(e.mode === 'cities' ? { emails_up_to: e.emailsUpTo, most_per_city: e.mostPerCity,
    unknown_cities: e.unknownCities } : {}),
});

export type AgentFindFail = RunFail & { estimate?: Json };

const estimateOnlyOf = (v: unknown): boolean | null =>
  (v === undefined || v === null || v === true || v === 'true' ? true : v === false || v === 'false' ? false : null);

export async function agentFindBusinesses(userId: string, tokenId: string, id: unknown,
  opts: { estimateOnly: unknown; timeZone?: unknown; maxCostUsd?: unknown },
): Promise<{ ok: Json; sheetIds?: string[] } | AgentFindFail> {
  const rec = loadLocal(userId, idOf(id));
  if (!rec) return notFound;
  const timeZone = timeZoneOf(opts.timeZone);
  if (opts.timeZone !== undefined && opts.timeZone !== null && !timeZone) {
    return bad('time_zone must be an IANA time zone, such as Europe/Berlin or America/New_York.');
  }
  const estimateOnly = estimateOnlyOf(opts.estimateOnly);
  if (estimateOnly === null) return bad('estimate_only must be true or false.');
  if (estimateOnly) {
    const out = await estimateFindBusinesses(userId, rec);
    return 'fail' in out ? out : { ok: { estimate_only: true, ...estimateJson(out.ok) } };
  }
  const most = usdLimitOf(opts.maxCostUsd, 'max_cost_usd');
  if ('error' in most) return bad(most.error);
  if (most.value === null) {
    return bad('Finding businesses needs max_cost_usd: the most it may cost in dollars, the high end of its estimate '
      + '(ask for the estimate first). Nothing was searched.');
  }
  const capped = spendCapRefusal(userId, tokenId, null);
  if (capped) return { fail: 'forbidden', message: capped };
  const refuse = () => { const r = takeRunStart(userId, tokenId); return r ? startRefusalMessage(r) : null; };
  const out = await startFindBusinesses(userId, rec, { maxCostUsd: most.value, timeZone, refuse });
  if ('fail' in out) {
    const { estimate, ...fail } = out;
    return estimate ? { ...fail, estimate: estimateJson(estimate) } : fail;
  }
  return {
    ok: { day: out.ok.day, run_id: out.ok.run_id, ...estimateJson(out.ok.estimate), next: RESEARCH_NEXT },
    sheetIds: [rec.searches_sheet_id, ...(rec.businesses_sheet_id ? [rec.businesses_sheet_id] : [])],
  };
}
