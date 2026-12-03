// The cities a city table's Find businesses would search that can't be searched, for its estimate: the Searches rows
// with no result yet in the search's column, read in row order a page at a time (at most LOCAL_CITY_SCAN_ROWS, never
// the whole sheet), their City and State as the search sends them (a short state in full, "Dallas, TX" in City
// split: lib/local/city-ready.ts). The first LOCAL_CITY_CHECK_MAX distinct ones are checked in one free dry run
// (services/local-maps-free.ts), the ones Google Maps' data doesn't know kept; then the ones with no state at all
// (state ''), which treg refuses, free. No dry run could be made: only those.
import { db } from '../lib/db';
import { parseRowData } from '../lib/sql-rows';
import { statusMatches } from '../lib/enrich-seed';
import { LOCAL_CITY_CHECK_MAX, LOCAL_CITY_SCAN_ROWS } from '../lib/constants';
import { getSheetColumns } from '../lib/sql-helpers';
import { recallChoices } from '../lib/enrich-run-recall';
import { citySearchColumnsOf } from '../lib/local/city';
import { readyCity } from '../lib/local/city-ready';
import { categoriesOf } from '../lib/local/category-words';
import { isCityCountry, regionOf, type CityLine } from '../lib/local/regions';
import { newestColumnRun } from './enrich-column';
import { unknownCities } from './local-maps-free';
import type { LocalRecord } from './local-store';

const PAGE = 500;

export async function citiesToSearch(userId: string, r: LocalRecord, column: string): Promise<CityLine[]> {
  const sheet = r.searches_sheet_id;
  const run = newestColumnRun(sheet, userId, column);
  const cols = run && citySearchColumnsOf(recallChoices(run.config, column).inputs, getSheetColumns(sheet, userId));
  if (!cols || !isCityCountry(r.country) || !r.category) return [];
  const country = r.country;
  const page = db.prepare(`SELECT row_index, data FROM rows WHERE sheet_id = ? AND user_id = ? AND row_index > ?
    ORDER BY row_index LIMIT ?`);
  const cities = new Map<string, CityLine>();
  const noState = new Map<string, CityLine>();
  for (let after = -1, read = 0; read < LOCAL_CITY_SCAN_ROWS && cities.size < LOCAL_CITY_CHECK_MAX;) {
    const rows = page.all(sheet, userId, after, PAGE) as Array<{ row_index: number; data: string }>;
    if (rows.length === 0) break;
    after = rows[rows.length - 1].row_index;
    read += rows.length;
    for (const row of rows) {
      const data = parseRowData(row.data);
      if (!statusMatches(data[column], 'no_result')) continue;
      const ready = readyCity({ search: null, city: data[cols.city], state: data[cols.state] },
        { category: null, country }) ?? {};
      const city = (ready.city ?? data[cols.city] ?? '').trim();
      const typed = (ready.state ?? data[cols.state] ?? '').trim();
      if (city && !typed && noState.size < LOCAL_CITY_CHECK_MAX) noState.set(city.toLowerCase(), { city, state: '' });
      if (!city || !typed) continue;
      const state = regionOf(country, typed) ?? typed;
      const key = `${city.toLowerCase()}\u0000${state.toLowerCase()}`;
      if (!cities.has(key) && cities.size < LOCAL_CITY_CHECK_MAX) cities.set(key, { city, state });
    }
  }
  const category = categoriesOf(r.category)[0] ?? '';
  const unknown = cities.size ? await unknownCities(userId, category, country, [...cities.values()]) : [];
  return [...unknown ?? [], ...noState.values()];
}
