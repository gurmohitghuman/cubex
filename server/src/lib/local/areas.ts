// A local business table's areas (pure): the country's name from its two letters, an area as it is searched
// ("Sydney" in AU → "Sydney, Australia"), the same area typed twice kept once whatever its capitals, and a Searches
// row made ready before the Maps search runs (an area added as a row gets the table's business and country).
import { COUNTRY_CODES, isCountryCode } from './countries';
import { holdsRunMarker } from '../run-markers';

// The country's English name from its two letters, or null for letters that name no country (ISO's list:
// lib/local/countries.ts; Intl alone also names the EU, the UN, test codes and countries that no longer exist).
export function countryName(code: string): string | null {
  if (!isCountryCode(code)) return null;
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' }).of(code.toUpperCase());
    return name && name.toUpperCase() !== code.toUpperCase() && !/^unknown/i.test(name) ? name : null;
  } catch {
    return null;
  }
}

const bare = (s: string) => s.toLowerCase().replace(/\./g, '').trim();
let names: Set<string> | null = null;
// Every country's English name, worked out once.
function countryNames(): Set<string> {
  names ??= new Set(COUNTRY_CODES.flatMap(code => { const n = countryName(code); return n ? [bare(n)] : []; }));
  return names;
}
// Common short and everyday forms people write after a comma. Two-letter codes other than the table's own aren't
// here: many are also state letters (Denver, CO), which still need the country.
const SHORT_FORMS = new Set(['uk', 'gb', 'great britain', 'britain', 'england', 'scotland', 'wales',
  'northern ireland', 'us', 'usa', 'america', 'united states of america', 'uae', 'nz']);

// Spaces and commas tidied: "  Sydney ,NSW, " → "Sydney, NSW".
export const tidyArea = (area: string): string =>
  area.replace(/\s+/g, ' ').replace(/\s*,\s*/g, ', ').replace(/^[\s,]+|[\s,]+$/g, '').replace(/(, )+/g, ', ');

// The area as searched: the country's name added unless the area already ends with a country: the table's own
// name, or after a comma any country's name, the table's own two letters or a common form such as UK or USA. Alone,
// another country's name is a place in this one (Georgia, Jordan or Lebanon in the US) and gets the country.
export function areaIn(area: string, country: string, name: string): string {
  const tidy = tidyArea(area);
  if (!tidy) return '';
  const parts = tidy.split(', ');
  const last = bare(parts[parts.length - 1]);
  const ends = last === bare(name)
    || (parts.length > 1 && (countryNames().has(last) || last === country.toLowerCase() || SHORT_FORMS.has(last)));
  return ends ? tidy : `${tidy}, ${name}`;
}

// The areas once each, compared without capitals; the first spelling is kept.
export function uniqueAreas(areas: string[]): string[] {
  const seen = new Set<string>();
  return areas.filter(a => {
    const key = a.toLowerCase();
    if (!a || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// A Searches row before a search: the cells to write so it searches as the first rows do (an empty Search takes
// the table's business; an area without the country gets it), or null when it needs nothing or has no area. A cell
// holding a run's mark (⏳, ❌, ⏭️, ➕: a run wrote it) is no area and no Search, and is never written.
export function readySearch(row: { search: unknown; area: unknown }, t: { business: string; country: string }):
  Record<string, string> | null {
  const area = row.area === null || row.area === undefined ? '' : String(row.area);
  if (!area.trim() || holdsRunMarker(area)) return null;
  const name = countryName(t.country);
  const cells: Record<string, string> = {};
  const search = row.search === null || row.search === undefined ? '' : String(row.search);
  if (!search.trim()) cells.search = t.business;
  const searched = name ? areaIn(area, t.country, name) : area;
  if (searched && searched !== area) cells.area = searched;
  return Object.keys(cells).length > 0 ? cells : null;
}
