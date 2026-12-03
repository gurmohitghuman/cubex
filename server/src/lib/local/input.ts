// What a local business table is made from, checked (pure): the app sends
// camelCase, /api/v1 and MCP snake_case. A kind of business, one or more areas
// and the country (two letters): each area becomes a Searches row, with the
// country's name added once (lib/local/areas.ts), the same area kept once.
// Steps default to Contacts; a step that reads a social link brings it along.
// The filters become the Matches view.
import { LOCAL_MAX_AREAS, LOCAL_MAX_TEXT_CHARS } from '../constants';
import { NEEDS_CONTACTS, STEPS, type LocalStep } from './names';
import { areaIn, countryName, tidyArea, uniqueAreas } from './areas';
import { countryCodeOf } from './countries';

export interface LocalInput {
  business: string;
  areas: string[];        // as searched: "Sydney, Australia"
  country: string;        // two letters, upper case
  steps: LocalStep[];
  noWebsite: boolean;
  minRating: number | null;
  minReviews: number | null;
}

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const KEYS = {
  app: ['business', 'areas', 'country', 'steps', 'noWebsite', 'minRating', 'minReviews'],
  v1: ['business', 'areas', 'country', 'steps', 'no_website', 'min_rating', 'min_reviews'],
};

export function localInputOf(b: Record<string, unknown>, from: 'app' | 'v1' | 'mcp'):
  { ok: LocalInput } | { error: string } {
  const keys = KEYS[from === 'app' ? 'app' : 'v1'];
  const stray = Object.keys(b).find(k => !keys.includes(k) && b[k] !== undefined);
  if (stray) return { error: `Unknown field ${stray}.` };
  const field = (camel: string, snake: string) => (from === 'app' ? b[camel] : b[snake]);
  const name = (camel: string, snake: string) => (from === 'app' ? camel : snake);

  if (typeof b.business !== 'string' || !clean(b.business)) {
    return { error: 'business is required: what kind of business, such as plumbers.' };
  }
  const business = clean(b.business);
  if (business.length > LOCAL_MAX_TEXT_CHARS) {
    return { error: `business is at most ${LOCAL_MAX_TEXT_CHARS} characters.` };
  }
  const typed = typeof b.country === 'string' ? b.country.trim() : '';
  if (!typed) return { error: 'country is required: its two letters, such as US, GB or AU.' };
  const country = countryCodeOf(typed);
  const cname = countryName(country);
  if (!cname) {
    return { error: `country "${typed.slice(0, 20)}" isn't a country's two letters: such as US, GB or AU.` };
  }
  const raw = b.areas;
  if (!Array.isArray(raw) || raw.some(s => typeof s !== 'string')) {
    return { error: 'areas is a list of places: towns, suburbs or neighbourhoods.' };
  }
  // The same area twice (whatever its capitals) is searched, and paid for, once.
  const given = uniqueAreas((raw as string[]).map(tidyArea));
  if (given.length === 0 || given.length > LOCAL_MAX_AREAS) {
    return { error: `areas lists 1 to ${LOCAL_MAX_AREAS} places.` };
  }
  const long = given.find(s => s.length > LOCAL_MAX_TEXT_CHARS);
  if (long) return { error: `An area is at most ${LOCAL_MAX_TEXT_CHARS} characters: "${long.slice(0, 40)}…".` };
  const areas = uniqueAreas(given.map(a => areaIn(a, country, cname)));

  const steps = b.steps ?? ['contacts'];
  if (!Array.isArray(steps) || steps.some(s => !(STEPS as readonly unknown[]).includes(s))) {
    return { error: `steps lists any of ${STEPS.join(', ')} (none: only the businesses).` };
  }
  const picked = new Set(steps as LocalStep[]);
  if (NEEDS_CONTACTS.some(s => picked.has(s))) picked.add('contacts');

  const noWebsite = field('noWebsite', 'no_website') ?? false;
  if (typeof noWebsite !== 'boolean') return { error: `${name('noWebsite', 'no_website')} must be true or false.` };
  const rating = field('minRating', 'min_rating') ?? null;
  if (rating !== null && (typeof rating !== 'number' || !Number.isFinite(rating) || rating < 1 || rating > 5)) {
    return { error: `${name('minRating', 'min_rating')} must be a number from 1 to 5, such as 4.5.` };
  }
  const reviews = field('minReviews', 'min_reviews') ?? null;
  if (reviews !== null && (typeof reviews !== 'number' || !Number.isSafeInteger(reviews) || reviews < 0
    || reviews > 1e9)) {
    return { error: `${name('minReviews', 'min_reviews')} must be a whole number, 0 or more.` };
  }
  return {
    ok: {
      business, areas, country, steps: STEPS.filter(s => picked.has(s)), noWebsite,
      minRating: rating as number | null, minReviews: reviews as number | null,
    },
  };
}
