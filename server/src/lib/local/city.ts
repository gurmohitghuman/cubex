// Every business in each city (pure): what a 'cities' local business table runs and holds (migration 080). Its
// Searches rows are a Google Maps category and a city; "Businesses found" starts MapsData's lead scrape for each row
// (mapsdata.web.scrape.job.start, a job that answers later), and the results file's rows, every business it scraped,
// become Businesses rows, once each by their Maps link. Each business with an email costs one lead ($0.0019 on
// 2026-12-03); the rest come free (results scope "all"). The file has no place id, cid or coordinates, so the Maps
// rank step can't run on these rows, and Google reviews reads the Maps link instead (plans/local-businesses-city.md).
import type { ListSpec } from '../social/platforms';
import type { InputBinding } from '../enrich-run-input';
import { jsonTemplateOf } from '../enrich-template';
import { BUSINESS_COLUMNS as B, REVIEW_COLUMNS as R, STEP_COLUMNS as S, type LocalStep } from './names';
import { mapsCountry, type CityCountry } from './regions';

export const CITY_TOOL = 'mapsdata.web.scrape.job.start';
export const CITY_SEARCH_COLUMNS = { search: 'Search', city: 'City', state: 'State', found: 'Businesses found' } as
  const;
export const CITY_COLUMNS = { city: 'City', state: 'State', zip: 'Zip code' } as const;
export const REVIEW_MAPS = 'Maps link';

// The most businesses with an email a city search buys (its hold), and the one a new table starts with.
export const CITY_MOSTS: readonly number[] = [100, 500, 1000, 5000];
export const CITY_MOST_DEFAULT = 500;

const field = (path: string, columnName: string) => ({ path, columnName });
export const CITY_SPEC: ListSpec = {
  toolId: CITY_TOOL, provider: null, inputs: {},
  fields: [field('$.name', B.name), field('$.categories', B.category), field('$.address', B.address),
    field('$.city', CITY_COLUMNS.city), field('$.state', CITY_COLUMNS.state), field('$.zip_code', CITY_COLUMNS.zip),
    field('$.phone', B.phone), field('$.website', B.website), field('$.email', S.email),
    field('$.rating', B.rating), field('$.review_count', B.reviews), field('$.google_maps_url', B.maps)],
  dedupe: { path: '$.google_maps_url' },
};

// One city a job: its row's City and State, the state in full (lib/local/regions.ts readies a short one).
export const CITIES_TEMPLATE = JSON.stringify([{ city: `{{${CITY_SEARCH_COLUMNS.city}}}`,
  state: `{{${CITY_SEARCH_COLUMNS.state}}}` }]);

// The job's inputs: the row's category and city, and the fixed ones. total_limit is the hold (a fixed value, as a
// tool that answers later needs: lib/enrich-async-tool.ts); one email a business, each its own paid lead; only the
// category asked for, not up to four related ones (whose emails would be paid too).
export function cityInputs(country: CityCountry, most: number): Record<string, InputBinding> {
  return {
    query: { column: CITY_SEARCH_COLUMNS.search }, cities: { value: CITIES_TEMPLATE },
    country: { value: mapsCountry(country) }, total_limit: { value: String(most) },
    limit_basis: { value: 'emails' }, max_emails_per_company: { value: '1' }, include_variants: { value: 'false' },
  };
}
// Every business the job scraped, those without an email too (free).
export const CITY_RESULTS = { scope: 'all' };

// The Searches columns the job reads: Search (its `query` binding) and the City and State its cities template
// names, each only while Searches has it (a rename rewrites both). null: not a city search.
export interface CitySearchColumns { search: string | null; city: string; state: string }
export function citySearchColumnsOf(inputs: Record<string, InputBinding>, columns: string[]):
  CitySearchColumns | null {
  const has = (name: string | null): string | null =>
    (name === null ? null : columns.find(c => c.toLowerCase() === name.trim().toLowerCase()) ?? null);
  const q = inputs.query;
  const t = inputs.cities;
  const json = t && 'value' in t ? jsonTemplateOf(t.value) : null;
  const first = Array.isArray(json) && json[0] && typeof json[0] === 'object'
    ? json[0] as Record<string, unknown> : null;
  const ref = (v: unknown) => (typeof v === 'string' ? /^\{\{([^{}]+)\}\}$/.exec(v.trim())?.[1] ?? null : null);
  const city = has(ref(first?.city));
  const state = has(ref(first?.state));
  return city && state ? { search: has(q && 'column' in q ? q.column : null), city, state } : null;
}

// The most a city of a run config's fixed total_limit, or null.
export function mostOf(inputs: Record<string, InputBinding>): number | null {
  const v = inputs.total_limit;
  const n = v && 'value' in v ? Number(v.value) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// The steps a city table can't set up: Maps rank needs the place id and coordinates the file doesn't have.
export const NOT_IN_CITIES: readonly LocalStep[] = ['maps_rank'];

// Businesses' columns in a city table: the file's, Domain, the copies, then each step picked (lib/local/spec.ts
// stepColumns gives the steps' own), Email always (the job fills it).
export const CITY_BUSINESS_HEAD = [B.name, B.category, B.address, CITY_COLUMNS.city, CITY_COLUMNS.state,
  CITY_COLUMNS.zip, B.phone, B.website, B.domain, S.email, B.rating, B.reviews, B.maps, B.search, B.firstSeen];
export const CITY_SEARCHES_COLUMNS = [CITY_SEARCH_COLUMNS.search, CITY_SEARCH_COLUMNS.city, CITY_SEARCH_COLUMNS.state,
  CITY_SEARCH_COLUMNS.found];
export const CITY_REVIEW_COLUMNS = [R.business, REVIEW_MAPS, R.stars, R.text, R.date, R.reviewer, R.reply];
