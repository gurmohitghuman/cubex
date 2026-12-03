// A local business table's runs as their starts take them, built against
// treg's catalog before the table is made (services/local-create.ts): the search (a list from Searches into
// Businesses, kept, First seen the day each business is added: Google Maps' search on each row with an Area, or in
// a city table the city search on each row with a City, lib/local/city.ts), and the steps chosen on
// Businesses: Contacts, the Facebook page, the Instagram account, live Meta ads and the Maps rank (one answer a
// row), and Google reviews (a list into Reviews, kept). None of them runs
// here. A search or reviews tool Cubex can't add rows from now (addsRows) is
// refused. The run builders are Social research's (services/social-steps.ts).
import { LOCAL_PER_SEARCH, LOCAL_REVIEWS_PER_BUSINESS } from '../lib/constants';
import type { EnrichRunInput } from '../lib/enrich-run-input';
import type { ListCopyInput } from '../lib/enrich-list-input';
import { BUSINESS_COLUMNS as B, REVIEW_COLUMNS as R, SEARCH_COLUMNS as Q, STEP_COLUMNS as S, type LocalStep }
  from '../lib/local/names';
import { REVIEWS_SPEC, ROWS_PATH, SEARCH_SPEC, stepSpecFor } from '../lib/local/spec';
import {
  CITY_MOST_DEFAULT, CITY_RESULTS, CITY_SEARCH_COLUMNS as CQ, CITY_SPEC, REVIEW_MAPS, cityInputs,
} from '../lib/local/city';
import type { CityCountry } from '../lib/local/regions';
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

// Search copied into each business, and First seen (the day each is added).
const copies = (): ListCopyInput[] => [{ from: Q.search, to: B.search }, { from: '', to: B.firstSeen, day: null,
  stamp: true }];

async function mapsSearch(): Promise<BuiltRun | RunFail> {
  const maps = await listTool(SEARCH_SPEC.toolId, 'Google Maps search');
  if (maps) return maps;
  return built(named(listInput(SEARCH_SPEC, Q.found,
    { [SEARCH_SPEC.query]: { column: Q.search }, [SEARCH_SPEC.location]: { column: Q.area } }, LOCAL_PER_SEARCH,
    copies(), filled(Q.area))), [Q.search, Q.area], 'The Google Maps search');
}

// One city a row: its results file's rows (every business scraped, scope all) become Businesses rows. Its rule reads
// City only: a row's State may come from its City ("Dallas, TX") as the search seeds it (local-searches.ts), after
// the rule is read, and every count of the rows it would search reads the rule on the cells as they are. A row with
// no state at all is the search's to refuse, free.
async function citySearch(country: CityCountry, most: number): Promise<BuiltRun | RunFail> {
  const refused = await listTool(CITY_SPEC.toolId, 'city search');
  if (refused) return refused;
  const input = listInput(CITY_SPEC, CQ.found, cityInputs(country, most), LOCAL_PER_SEARCH, copies(),
    filled(CQ.city));
  return built({ ...input, resultsInputs: CITY_RESULTS }, [CQ.search, CQ.city, CQ.state], 'The city search');
}

export type BuildInput = Pick<LocalInput, 'steps' | 'mode' | 'country' | 'mostPerCity'>;

// The runs for the steps picked. businessColumns: the Businesses sheet's columns (lib/local/spec.ts).
export async function buildLocalRuns(input: BuildInput, businessColumns: string[]):
  Promise<{ ok: LocalRuns } | RunFail> {
  const cities = input.mode === 'cities';
  const search = cities ? await citySearch(input.country as CityCountry, input.mostPerCity ?? CITY_MOST_DEFAULT)
    : await mapsSearch();
  if ('fail' in search) return search;

  const steps: Partial<Record<OneAnswerStep, BuiltRun>> = {};
  for (const step of input.steps) {
    if (step === 'reviews') continue;
    const spec = stepSpecFor(step, input.mode);
    const run = await built(stepInput(spec.tool, spec.column, filled(spec.needs)), businessColumns, spec.column);
    if ('fail' in run) return run;
    steps[step] = run;
  }

  let reviews: BuiltRun | null = null;
  if (input.steps.includes('reviews')) {
    const refused = await listTool(REVIEWS_SPEC.toolId, 'Google reviews');
    if (refused) return refused;
    const values = Object.fromEntries(Object.entries(REVIEWS_SPEC.values).map(([k, value]) => [k, { value }]));
    // A city table's businesses have no place id: the reviews tool takes their Maps link as well.
    const [place, kept] = cities ? [B.maps, REVIEW_MAPS] : [B.placeId, R.placeId];
    const run = await built(named(listInput(REVIEWS_SPEC, S.reviews,
      { place: { column: place }, ...values }, LOCAL_REVIEWS_PER_BUSINESS,
      [{ from: B.name, to: R.business }, { from: place, to: kept }], filled(place))),
    businessColumns, 'Google reviews');
    if ('fail' in run) return run;
    reviews = run;
  }
  return { ok: { search, steps, reviews } };
}
