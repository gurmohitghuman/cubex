// A city table's Searches row before its city search (pure; services/local-searches.ts writes the cells): an empty
// Search takes the table's category, a state written short or in other capitals is spelled as Google Maps' data
// does ("tx" → Texas), and "Austin, TX" typed into City with State empty becomes the two. A cell holding a run's
// mark (⏳, ❌, ⏭️, ➕: a run wrote it) is never read or written. null: the row needs nothing, or has no city.
import { holdsRunMarker } from '../run-markers';
import { isCityCountry, readCityLine, regionOf } from './regions';

const text = (v: unknown) => (v === null || v === undefined ? '' : String(v));

export function readyCity(row: { search: unknown; city: unknown; state: unknown },
  t: { category: string | null; country: string }): { search?: string; city?: string; state?: string } | null {
  const city = text(row.city);
  const state = text(row.state);
  if (!city.trim() || holdsRunMarker(city) || holdsRunMarker(state) || !isCityCountry(t.country)) return null;
  const out: { search?: string; city?: string; state?: string } = {};
  const search = text(row.search);
  if (!search.trim() && !holdsRunMarker(search) && t.category) out.search = t.category;
  if (!state.trim()) {
    const read = city.includes(',') ? readCityLine(t.country, city) : null;
    if (read && 'ok' in read) { out.city = read.ok.city; out.state = read.ok.state; }
  } else {
    const full = regionOf(t.country, state);
    if (full && full !== state) out.state = full;
  }
  return Object.keys(out).length > 0 ? out : null;
}
