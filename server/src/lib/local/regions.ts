// Every business in each city (pure): the four countries the city search covers, their regions as Google Maps'
// data names them (mapsdata.places.areas, read 2026-12-03), the short forms people write for a state ("TX", "ON",
// "NSW"), and a city line read as a city and its state ("Austin, TX" → Austin, Texas). The UK's regions are the
// data's own areas ("North West"), not England, Scotland's cities or counties.
export type CityCountry = 'US' | 'CA' | 'GB' | 'AU';
export const CITY_COUNTRIES: readonly CityCountry[] = ['US', 'CA', 'GB', 'AU'];
export const isCityCountry = (code: string): code is CityCountry =>
  (CITY_COUNTRIES as readonly string[]).includes(code);
// The country as the city search takes it (GB is "uk" there).
export const mapsCountry = (code: CityCountry): string => (code === 'GB' ? 'uk' : code.toLowerCase());

export const REGIONS: Record<CityCountry, readonly string[]> = {
  US: ['Alabama', 'Alaska', 'Arizona', 'Arkansas', 'California', 'Colorado', 'Connecticut', 'Delaware', 'Florida',
    'Georgia', 'Hawaii', 'Idaho', 'Illinois', 'Indiana', 'Iowa', 'Kansas', 'Kentucky', 'Louisiana', 'Maine',
    'Maryland', 'Massachusetts', 'Michigan', 'Minnesota', 'Mississippi', 'Missouri', 'Montana', 'Nebraska', 'Nevada',
    'New Hampshire', 'New Jersey', 'New Mexico', 'New York', 'North Carolina', 'North Dakota', 'Ohio', 'Oklahoma',
    'Oregon', 'Pennsylvania', 'Rhode Island', 'South Carolina', 'South Dakota', 'Tennessee', 'Texas', 'Utah',
    'Vermont', 'Virginia', 'Washington', 'West Virginia', 'Wisconsin', 'Wyoming'],
  CA: ['Ontario', 'Quebec', 'British Columbia', 'Alberta', 'Manitoba', 'Saskatchewan', 'Nova Scotia', 'New Brunswick',
    'Newfoundland and Labrador', 'Prince Edward Island', 'Northwest Territories', 'Yukon', 'Nunavut'],
  GB: ['Scotland', 'Wales', 'Northern Ireland', 'London', 'South East', 'South West', 'East of England',
    'East Midlands', 'West Midlands', 'Yorkshire and the Humber', 'North East', 'North West'],
  AU: ['New South Wales', 'Victoria', 'Queensland', 'Western Australia', 'South Australia', 'Tasmania',
    'Australian Capital Territory', 'Northern Territory'],
};

const US_SHORT = 'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC '
  + 'ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY';
// Each country's short forms, in the order of REGIONS, plus the everyday ones.
const SHORT: Record<CityCountry, Record<string, string>> = {
  US: Object.fromEntries(US_SHORT.split(' ').map((s, i) => [s.toLowerCase(), REGIONS.US[i]])),
  CA: {
    on: 'Ontario', qc: 'Quebec', 'québec': 'Quebec', bc: 'British Columbia', ab: 'Alberta', mb: 'Manitoba',
    sk: 'Saskatchewan', ns: 'Nova Scotia', nb: 'New Brunswick', nl: 'Newfoundland and Labrador',
    newfoundland: 'Newfoundland and Labrador', pe: 'Prince Edward Island', pei: 'Prince Edward Island',
    nt: 'Northwest Territories', yt: 'Yukon', nu: 'Nunavut',
  },
  GB: { 'greater london': 'London', 'yorkshire': 'Yorkshire and the Humber', 'east anglia': 'East of England' },
  AU: {
    nsw: 'New South Wales', vic: 'Victoria', qld: 'Queensland', wa: 'Western Australia', sa: 'South Australia',
    tas: 'Tasmania', act: 'Australian Capital Territory', nt: 'Northern Territory',
  },
};

// Names people write after the state for the country itself, dropped from a city line.
const COUNTRY_WORDS: Record<CityCountry, readonly string[]> = {
  US: ['us', 'usa', 'united states', 'united states of america', 'america'],
  CA: ['ca', 'canada'],
  GB: ['uk', 'gb', 'united kingdom', 'great britain', 'britain', 'england'],
  AU: ['au', 'australia'],
};

const fold = (s: string) => s.toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();

// The region's name as the data spells it, from its name in any case or a short form; null: not one of them.
export function regionOf(country: CityCountry, typed: string): string | null {
  const t = fold(typed);
  if (!t) return null;
  return REGIONS[country].find(r => r.toLowerCase() === t) ?? SHORT[country][t] ?? null;
}

export interface CityLine { city: string; state: string }
export type CityRead = { ok: CityLine } | { error: string };

// A line as a city and its state: the last part after a comma is the state, a country's name after it is
// dropped ("Austin, TX, USA"). England after a UK city is the country here: its region is still needed.
export function readCityLine(country: CityCountry, line: string): CityRead {
  const parts = line.split(',').map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  while (parts.length > 2 && COUNTRY_WORDS[country].includes(fold(parts[parts.length - 1]))) parts.pop();
  if (parts.length > 1 && COUNTRY_WORDS[country].includes(fold(parts[parts.length - 1]))
    && !regionOf(country, parts[parts.length - 1])) parts.pop();
  const shown = parts.join(', ') || line.trim();
  if (parts.length < 2) {
    return { error: `"${shown.slice(0, 60)}" needs its ${stateWord(country)}: ${example(country)}.` };
  }
  const state = regionOf(country, parts[parts.length - 1]);
  if (!state) {
    return { error: `"${parts[parts.length - 1].slice(0, 40)}" isn't a ${stateWord(country)} the city search knows`
      + `${country === 'GB' ? `: use one of ${REGIONS.GB.join(', ')}` : ''}.` };
  }
  return { ok: { city: parts.slice(0, -1).join(', '), state } };
}

export const stateWord = (country: CityCountry): string =>
  ({ US: 'state', CA: 'province', GB: 'region', AU: 'state' })[country];
export const example = (country: CityCountry): string =>
  ({ US: 'Austin, TX', CA: 'Toronto, ON', GB: 'Manchester, North West', AU: 'Brisbane, QLD' })[country];
// A city line as Searches shows it and as it is compared: "Austin, Texas".
export const cityText = (c: CityLine): string => (c.state ? `${c.city}, ${c.state}` : `${c.city} (no state)`);
