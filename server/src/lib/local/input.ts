// What a local business table is made from, checked (pure): the app sends
// camelCase, /api/v1 and MCP snake_case. A kind of business, one or more areas
// and the country (two letters): each area becomes a Searches row, with the
// country's name added once (lib/local/areas.ts), the same area kept once.
// Steps default to Contacts; a step that reads a social link brings it along.
// The filters become the Matches view. Every business in each city (every_business): the areas are cities with
// their state ("Austin, TX", read as Austin, Texas: lib/local/regions.ts), in the four countries the city search
// covers; category is the Google Maps category (worked out from business when left out: services/local-maps-free.ts)
// and most_per_city the most businesses with an email a city search buys.
import { LOCAL_CITY_MAX_MOST, LOCAL_MAX_AREAS, LOCAL_MAX_TEXT_CHARS } from '../constants';
import { NEEDS_CONTACTS, STEPS, type LocalMode, type LocalStep } from './names';
import { areaIn, countryName, tidyArea, uniqueAreas } from './areas';
import { countryCodeOf } from './countries';
import { CITY_MOST_DEFAULT, NOT_IN_CITIES } from './city';
import { CITY_COUNTRIES, cityText, isCityCountry, readCityLine, type CityLine } from './regions';

export interface LocalInput {
  mode: LocalMode;
  business: string;
  areas: string[];        // as searched: "Sydney, Australia"; a city table's "Austin, Texas"
  cities: CityLine[];     // a city table's, in the order of areas (none for 'areas')
  category: string | null;  // a city table's Google Maps category, as given (checked at create)
  mostPerCity: number | null; // a city table's most businesses with an email a city
  country: string;        // two letters, upper case
  steps: LocalStep[];
  noWebsite: boolean;
  minRating: number | null;
  minReviews: number | null;
}

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const KEYS = {
  app: ['business', 'areas', 'country', 'steps', 'noWebsite', 'minRating', 'minReviews', 'everyBusiness', 'category',
    'mostPerCity'],
  v1: ['business', 'areas', 'country', 'steps', 'no_website', 'min_rating', 'min_reviews', 'every_business',
    'category', 'most_per_city'],
};

type Cities = { cities: CityLine[]; category: string | null; mostPerCity: number };
// A city table's cities, category and most a city, or why not.
function citiesOf(b: Record<string, unknown>, given: string[], country: string, name: (c: string, s: string) => string,
  field: (c: string, s: string) => unknown): Cities | { error: string } {
  if (!isCityCountry(country)) {
    return { error: `Every business in each city covers ${CITY_COUNTRIES.map(c => countryName(c)).join(', ')} `
      + 'only. Leave every_business out to search up to 100 a place.' };
  }
  const cities: CityLine[] = [];
  const seen = new Set<string>();
  for (const line of given) {
    const read = readCityLine(country, line);
    if ('error' in read) return read;
    const key = cityText(read.ok).toLowerCase();
    if (!seen.has(key)) { seen.add(key); cities.push(read.ok); }
  }
  const cat = b.category ?? null;
  if (cat !== null && (typeof cat !== 'string' || !clean(cat) || clean(cat).length > LOCAL_MAX_TEXT_CHARS)) {
    return { error: `category is a Google Maps category such as Plumber, at most ${LOCAL_MAX_TEXT_CHARS} characters.` };
  }
  const most = field('mostPerCity', 'most_per_city') ?? CITY_MOST_DEFAULT;
  if (typeof most !== 'number' || !Number.isSafeInteger(most) || most < 1 || most > LOCAL_CITY_MAX_MOST) {
    return { error: `${name('mostPerCity', 'most_per_city')} is a whole number from 1 to `
      + `${LOCAL_CITY_MAX_MOST.toLocaleString('en-US')}: the most businesses with an email each city buys.` };
  }
  return { cities, category: cat === null ? null : clean(cat as string), mostPerCity: most };
}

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
  const every = field('everyBusiness', 'every_business') ?? false;
  if (typeof every !== 'boolean') return { error: `${name('everyBusiness', 'every_business')} must be true or false.` };
  if (!every && (b.category !== undefined || field('mostPerCity', 'most_per_city') !== undefined)) {
    return { error: `category and ${name('mostPerCity', 'most_per_city')} are for every business in each city: set `
      + `${name('everyBusiness', 'every_business')} too.` };
  }
  const city = every ? citiesOf(b, given, country, name, field) : null;
  if (city && 'error' in city) return city;
  const areas = city ? city.cities.map(cityText) : uniqueAreas(given.map(a => areaIn(a, country, cname)));

  const steps = b.steps ?? ['contacts'];
  if (!Array.isArray(steps) || steps.some(s => !(STEPS as readonly unknown[]).includes(s))) {
    return { error: `steps lists any of ${STEPS.join(', ')} (none: only the businesses).` };
  }
  const without = city ? NOT_IN_CITIES.find(s => (steps as unknown[]).includes(s)) : undefined;
  if (without) {
    return { error: `${without} needs Google's place id and the business's spot, which the city search doesn't `
      + 'give: leave it out, or search up to 100 a place.' };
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
      mode: city ? 'cities' : 'areas', business, areas, cities: city?.cities ?? [], category: city?.category ?? null,
      mostPerCity: city?.mostPerCity ?? null, country, steps: STEPS.filter(s => picked.has(s)), noWebsite,
      minRating: rating as number | null, minReviews: reviews as number | null,
    },
  };
}
