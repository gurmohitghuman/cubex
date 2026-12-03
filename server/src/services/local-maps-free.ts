// The free checks of a city table (plans/local-businesses-city.md), through treg's own free MapsData tools: the
// Google Maps category a kind of business is (mapsdata.places.categories.validate, then .search for suggestions),
// and which cities Google Maps' data knows (mapsdata.web.scrape.job.validate, the city search's dry run: it drops
// a city it doesn't know, and refuses when none is left). As services/job-count.ts: the person's own treg key, only
// while treg's catalog lists the tool free, with a max cost of 0 so treg charges nothing whatever the catalog says,
// never recorded as a call. Any failure means no check (null): the city search's own refusal still says why, free.
import { v4 as uuidv4 } from 'uuid';
import { tregCall } from '../lib/treg-call';
import { getCatalogEndpoint } from '../lib/treg-catalog';
import { LOCAL_CITY_CHECK_MAX, LOCAL_FREE_CHECK_MS, LOCAL_MAX_CATEGORIES } from '../lib/constants';
import { categoriesOf, categoryCandidates } from '../lib/local/category-words';
import { mapsCountry, type CityCountry, type CityLine } from '../lib/local/regions';
import { getTregToken } from './treg-key';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);

const VALIDATE = 'mapsdata.places.categories.validate';
const SEARCH = 'mapsdata.places.categories.search';
const DRY_RUN = 'mapsdata.web.scrape.job.validate';
const SUGGESTIONS = 5;

async function isFree(toolId: string): Promise<boolean> {
  const read = await getCatalogEndpoint(toolId);
  if (!read.ok || !isObj(read.body.endpoint)) return false;
  const cost = (read.body.endpoint as Json).cost;
  return isObj(cost) && cost.type === 'free' && (cost.usd === undefined || cost.usd === 0);
}

// One free call: its status and JSON answer, or null (no answer, not free, or charged after all).
async function call(token: string, toolId: string, q: Record<string, string> | null, body: Json | null):
  Promise<{ status: number; body: unknown } | null> {
  const ans = await tregCall(token, {
    method: body ? 'POST' : 'GET', path: `/call/${encodeURIComponent(toolId)}`,
    query: q ? new URLSearchParams(q).toString() : '', body: body ? JSON.stringify(body) : null,
    idempotencyKey: uuidv4(), routed: false, maxCostUsd: 0,
  }, AbortSignal.timeout(LOCAL_FREE_CHECK_MS)).catch(() => null);
  if (!ans || ans.status === null || (ans.meta.costMicro !== null && ans.meta.costMicro > 0)) return null;
  return { status: ans.status, body: ans.body };
}

// category: the Google Maps category the words are, or null with suggestions to pick from; rare: few businesses in
// the country use it, and alternatives are the ones they do.
export interface CategoryCheck { category: string | null; suggestions: string[]; rare: boolean; alternatives: string[] }

async function validate(token: string, name: string, country: string): Promise<Json | null> {
  const got = await call(token, VALIDATE, { name, country }, null);
  return got && got.status === 200 && isObj(got.body) ? got.body : null;
}

// The words as a Google Maps category (null: no check could be made now).
export async function checkCategory(userId: string, words: string, country: CityCountry):
  Promise<CategoryCheck | null> {
  const token = getTregToken(userId);
  const candidates = categoryCandidates(words);
  if (!token || candidates.length === 0 || !(await isFree(VALIDATE))) return null;
  const c = mapsCountry(country);
  const offered: string[] = [];
  for (const name of candidates) {
    const v = await validate(token, name, c);
    if (!v) return null;
    if (v.valid === true && typeof v.canonical === 'string' && v.canonical) {
      return { category: v.canonical, suggestions: [], rare: v.rare_in_country === true,
        alternatives: texts(v.local_alternatives) };
    }
    offered.push(...texts(v.suggestions));
  }
  // Not a category: categories with the words in them (the singular, as the search matches a part of a name).
  const found = await isFree(SEARCH)
    ? await call(token, SEARCH, { q: candidates[1] ?? candidates[0], limit: String(SUGGESTIONS), country: c }, null)
    : null;
  const listed = found?.status === 200 && isObj(found.body) && Array.isArray(found.body.data)
    ? found.body.data.flatMap(d => (isObj(d) && typeof d.name === 'string' ? [d.name] : [])) : [];
  return { category: null, suggestions: [...new Set([...listed, ...offered])].slice(0, SUGGESTIONS), rare: false,
    alternatives: [] };
}

// The kind of business as the app checks it: one category, or up to LOCAL_MAX_CATEGORIES with commas, each checked
// in turn. The first that isn't one is named (not), its suggestions written as the whole list with it swapped, so a
// pick replaces only it; more than the most: no check (the app says so first). null: no check could be made now.
export async function checkWords(userId: string, words: string, country: CityCountry):
  Promise<(CategoryCheck & { not?: string }) | null> {
  const parts = categoriesOf(words);
  if (parts.length <= 1) return checkCategory(userId, words, country);
  if (parts.length > LOCAL_MAX_CATEGORIES) return null;
  const done: string[] = [];
  for (const [i, part] of parts.entries()) {
    const one = await checkCategory(userId, part, country);
    if (!one) return null;
    if (!one.category) {
      const swap = (s: string) => [...done, s, ...parts.slice(i + 1)].join(', ');
      return { category: null, suggestions: one.suggestions.map(swap), rare: false, alternatives: [], not: part };
    }
    done.push(one.category);
  }
  return { category: done.join(', '), suggestions: [], rare: false, alternatives: [] };
}

// Each category of a Search as Google Maps spells it ("plumber" → Plumber), or the first that isn't one (with
// suggestions); null: no check could be made now.
export async function checkCategories(userId: string, categories: string[], country: CityCountry):
  Promise<{ ok: string[] } | { not: string; suggestions: string[] } | null> {
  const out: string[] = [];
  for (const name of categories) {
    const one = await checkCategory(userId, name, country);
    if (!one) return null;
    if (!one.category) return { not: name, suggestions: one.suggestions };
    out.push(one.category);
  }
  return { ok: out };
}

const cityKey = (c: CityLine) => `${c.city.toLowerCase()}\u0000${c.state.toLowerCase()}`;

// The cities Google Maps' data doesn't know (the first LOCAL_CITY_CHECK_MAX checked, one dry run), or null.
export async function unknownCities(userId: string, category: string, country: CityCountry, cities: CityLine[]):
  Promise<CityLine[] | null> {
  const token = getTregToken(userId);
  const sent = cities.slice(0, LOCAL_CITY_CHECK_MAX);
  if (!token || sent.length === 0 || !category || !(await isFree(DRY_RUN))) return null;
  const got = await call(token, DRY_RUN, null, {
    dry_run: true, query: category, country: mapsCountry(country), cities: sent, total_limit: 1, limit_basis: 'emails',
  });
  if (!got) return null;
  const error = isObj(got.body) && isObj(got.body.error) ? got.body.error : null;
  if (got.status === 400 && error?.code === 'missing_location') return sent;
  if (got.status !== 200 || !isObj(got.body) || !Array.isArray(got.body.cities)) return null;
  const known = new Set(got.body.cities.flatMap(c => (isObj(c) && typeof c.city === 'string'
    && typeof c.state === 'string' ? [cityKey({ city: c.city, state: c.state })] : [])));
  return sent.filter(c => !known.has(cityKey(c)));
}
