// A local business table's runs as their starts take them, built against
// treg's catalog before the table is made (services/local-create.ts): the Maps
// search (a list from Searches into Businesses, on each row with an Area,
// kept, First seen the day each business is added), and the steps chosen on Businesses: Contacts, the Facebook
// page, the Instagram account, live Meta ads and the Maps rank (one answer a
// row), and Google reviews (a list into Reviews, kept). None of them runs
// here. A search or reviews tool Cubex can't add rows from now (addsRows) is
// refused. The run builders are Social research's (services/social-steps.ts).
import { LOCAL_PER_SEARCH, LOCAL_REVIEWS_PER_BUSINESS } from '../lib/constants';
import type { EnrichRunInput } from '../lib/enrich-run-input';
import { BUSINESS_COLUMNS as B, REVIEW_COLUMNS as R, SEARCH_COLUMNS as Q, STEP_COLUMNS as S, type LocalStep }
  from '../lib/local/names';
import { REVIEWS_SPEC, ROWS_PATH, SEARCH_SPEC, STEP_SPECS } from '../lib/local/spec';
import type { LocalInput } from '../lib/local/input';
import { addsRows, getTool } from './enrich-catalog';
import { built, listInput, stepInput, type BuiltRun } from './social-steps';
import type { RunFail } from './run-shared';

export type OneAnswerStep = Exclude<LocalStep, 'reviews'>;
export interface LocalRuns {
  search: BuiltRun; steps: Partial<Record<OneAnswerStep, BuiltRun>>; reviews: BuiltRun | null;
}

const filled = (column: string) => `{{${column}}} is not empty`;
// Crawl4AI's answer names its businesses' list: $.rows.
const named = (input: EnrichRunInput): EnrichRunInput => ({ ...input, list: { ...input.list!, itemsPath: ROWS_PATH } });

async function listTool(toolId: string, what: string): Promise<RunFail | null> {
  const tool = await getTool(toolId);
  if (!('ok' in tool)) return { fail: 'upstream', message: `treg's ${what} can't be read now: ${tool.message}` };
  if (!(await addsRows(tool.ok))) {
    return { fail: 'bad_request',
      message: `treg's ${what} doesn't answer as rows Cubex can add now. Try again later.` };
  }
  return null;
}

// The runs for the steps picked. businessColumns: the Businesses sheet's columns (lib/local/spec.ts).
export async function buildLocalRuns(input: Pick<LocalInput, 'steps'>, businessColumns: string[]):
  Promise<{ ok: LocalRuns } | RunFail> {
  const maps = await listTool(SEARCH_SPEC.toolId, 'Google Maps search');
  if (maps) return maps;
  const search = await built(named(listInput(SEARCH_SPEC, Q.found,
    { [SEARCH_SPEC.query]: { column: Q.search }, [SEARCH_SPEC.location]: { column: Q.area } }, LOCAL_PER_SEARCH,
    [{ from: Q.search, to: B.search }, { from: '', to: B.firstSeen, day: null, stamp: true }], filled(Q.area))),
  [Q.search, Q.area], 'The Google Maps search');
  if ('fail' in search) return search;

  const steps: Partial<Record<OneAnswerStep, BuiltRun>> = {};
  for (const step of input.steps) {
    if (step === 'reviews') continue;
    const spec = STEP_SPECS[step];
    const run = await built(stepInput(spec.tool, spec.column, filled(spec.needs)), businessColumns, spec.column);
    if ('fail' in run) return run;
    steps[step] = run;
  }

  let reviews: BuiltRun | null = null;
  if (input.steps.includes('reviews')) {
    const refused = await listTool(REVIEWS_SPEC.toolId, 'Google reviews');
    if (refused) return refused;
    const values = Object.fromEntries(Object.entries(REVIEWS_SPEC.values).map(([k, value]) => [k, { value }]));
    const run = await built(named(listInput(REVIEWS_SPEC, S.reviews,
      { place: { column: B.placeId }, ...values }, LOCAL_REVIEWS_PER_BUSINESS,
      [{ from: B.name, to: R.business }, { from: B.placeId, to: R.placeId }], filled(B.placeId))),
    businessColumns, 'Google reviews');
    if ('fail' in run) return run;
    reviews = run;
  }
  return { ok: { search, steps, reviews } };
}
