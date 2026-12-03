// Every business in each city, the pure parts (lib/local/regions.ts, category-words.ts, city-ready.ts, city.ts,
// input.ts): a city line read as a city and its state (short forms, a trailing country, the UK's regions), the
// words tried as a Google Maps category (plurals made singular), a Searches row readied before its search, the
// columns a city search reads from its run's inputs, and the create body in city mode.
import assert from 'node:assert/strict'
import { readCityLine, regionOf, mapsCountry } from '../../server/src/lib/local/regions'
import { categoryCandidates, categoriesOf } from '../../server/src/lib/local/category-words'
import { readyCity } from '../../server/src/lib/local/city-ready'
import { CITIES_TEMPLATE, citySearchColumnsOf, cityInputs, mostOf } from '../../server/src/lib/local/city'
import { localInputOf } from '../../server/src/lib/local/input'
import { businessColumnsOf, stepSpecFor } from '../../server/src/lib/local/spec'

const city = (country: 'US' | 'CA' | 'GB' | 'AU', line: string) => {
  const r = readCityLine(country, line)
  return 'ok' in r ? `${r.ok.city} | ${r.ok.state}` : `error: ${r.error}`
}

// A city line: the last part is the state; a country after it is dropped; a short state written in full.
assert.equal(city('US', 'Austin, TX'), 'Austin | Texas')
assert.equal(city('US', 'austin , texas, USA'), 'austin | Texas')
assert.equal(city('US', 'Washington, DC'), 'error: "DC" isn\'t a state the city search knows.')
assert.equal(city('US', 'Austin'), 'error: "Austin" needs its state: Austin, TX.')
assert.equal(city('US', 'St. Louis, Mo.'), 'St. Louis | Missouri')
assert.equal(city('CA', 'Toronto, ON'), 'Toronto | Ontario')
assert.equal(city('CA', 'Québec, QC, Canada'), 'Québec | Quebec')
assert.equal(city('AU', 'Brisbane, QLD'), 'Brisbane | Queensland')
assert.equal(city('AU', 'Perth, WA, Australia'), 'Perth | Western Australia', 'WA in Australia, not Washington')
assert.equal(city('GB', 'Manchester, north west'), 'Manchester | North West')
assert.match(city('GB', 'Manchester, England'), /^error: "Manchester" needs its region/)
assert.match(city('GB', 'Leeds, Yorkshire'), /Leeds \| Yorkshire and the Humber/)
assert.match(city('GB', 'Bath, Somerset'), /^error: "Somerset" isn't a region .*: use one of Scotland, Wales/)
assert.equal(regionOf('US', 'new york'), 'New York')
assert.equal(regionOf('US', 'Ontario'), null)
assert.equal(mapsCountry('GB'), 'uk')
assert.equal(mapsCountry('CA'), 'ca')

// The words as typed first, then with the last word singular.
assert.deepEqual(categoryCandidates('plumbers'), ['plumbers', 'plumber'])
assert.deepEqual(categoryCandidates(' Hair  salons '), ['Hair salons', 'Hair salon'])
assert.deepEqual(categoryCandidates('bakeries'), ['bakeries', 'bakery', 'bakerie'])
assert.deepEqual(categoryCandidates('churches'), ['churches', 'church', 'churche'])
assert.deepEqual(categoryCandidates('glass'), ['glass'], 'no "glas"')
assert.deepEqual(categoryCandidates('Dentist'), ['Dentist'])
assert.deepEqual(categoryCandidates('  '), [])
assert.deepEqual(categoriesOf(' Plumber, Electrician ,, '), ['Plumber', 'Electrician'])

// A row before its search: the category when Search is empty, a short state in full, "City, ST" split in two; a
// run's mark is never read or written; a row with nothing to change is left alone.
const t = { category: 'Plumber', country: 'US' }
assert.deepEqual(readyCity({ search: '', city: 'Dallas', state: 'tx' }, t), { search: 'Plumber', state: 'Texas' })
assert.deepEqual(readyCity({ search: 'Electrician', city: 'Dallas, TX', state: '' }, t),
  { city: 'Dallas', state: 'Texas' })
assert.equal(readyCity({ search: 'Electrician', city: 'Dallas', state: 'Texas' }, t), null)
assert.equal(readyCity({ search: '', city: '', state: 'Texas' }, t), null, 'no city: nothing')
assert.equal(readyCity({ search: '', city: '⏳ Processing...', state: 'Texas' }, t), null)
assert.deepEqual(readyCity({ search: null, city: 'Dallas', state: 'Lone Star' }, t), { search: 'Plumber' },
  'a state it can\'t read is the job\'s to refuse')
assert.equal(readyCity({ search: '', city: 'Dallas', state: 'TX' }, { category: 'Plumber', country: 'FR' }), null)

// The columns a city search reads: Search through its query binding, City and State through its cities template.
const inputs = cityInputs('US', 250)
assert.deepEqual(citySearchColumnsOf(inputs, ['Search', 'City', 'State']), { search: 'Search', city: 'City',
  state: 'State' })
assert.deepEqual(citySearchColumnsOf({ ...inputs, query: { column: 'What' } }, ['city', 'state']),
  { search: null, city: 'city', state: 'state' }, 'any capitals; a Search the sheet lacks is null')
assert.equal(citySearchColumnsOf(inputs, ['Search', 'City']), null, 'no State column: not ready')
assert.equal(citySearchColumnsOf({ ...inputs, cities: { value: CITIES_TEMPLATE.replace('City', 'Town') } },
  ['Search', 'Town', 'State'])?.city, 'Town', 'a renamed City column')
assert.equal(mostOf(inputs), 250)
assert.equal(mostOf({ total_limit: { column: 'Most' } }), null, 'a column is no most')
assert.deepEqual(Object.fromEntries(Object.entries(inputs).filter(([k]) => k !== 'query' && k !== 'cities')),
  { country: { value: 'us' }, total_limit: { value: '250' }, limit_basis: { value: 'emails' },
    max_emails_per_company: { value: '1' }, include_variants: { value: 'false' } })

// The create body in city mode.
const body = (b: Record<string, unknown>) => {
  const i = localInputOf({ business: 'plumbers', areas: ['Austin, TX'], country: 'US', every_business: true, ...b },
    'v1')
  return 'error' in i ? i.error : i.ok
}
const ok = body({ areas: ['Austin, TX', 'austin, texas', 'Dallas, Texas, USA'], steps: ['meta_ads'] })
assert.ok(typeof ok !== 'string', String(ok))
assert.deepEqual([ok.mode, ok.areas, ok.cities, ok.category, ok.mostPerCity, ok.steps], ['cities',
  ['Austin, Texas', 'Dallas, Texas'], [{ city: 'Austin', state: 'Texas' }, { city: 'Dallas', state: 'Texas' }], null,
  500, ['contacts', 'meta_ads']], 'the same city twice is searched once; 500 a city by default')
assert.match(String(body({ country: 'FR', areas: ['Paris, IDF'] })), /^Every business in each city covers United/)
assert.match(String(body({ steps: ['maps_rank'] })), /^maps_rank needs Google's place id/)
assert.match(String(body({ areas: ['Austin'] })), /needs its state: Austin, TX/)
assert.match(String(body({ most_per_city: 0 })), /^most_per_city is a whole number from 1 to 10,000/)
assert.match(String(body({ most_per_city: 10_001 })), /most_per_city/)
assert.equal((body({ category: ' Plumber ', most_per_city: 2 }) as { category: string }).category, 'Plumber')
assert.match(String(body({ category: '' })), /^category is a Google Maps category/)
const areasOnly = localInputOf({ business: 'plumbers', areas: ['Sydney'], country: 'AU', category: 'Plumber' }, 'v1')
assert.ok('error' in areasOnly && /set every_business too/.test(areasOnly.error))
const app = localInputOf({ business: 'plumbers', areas: ['Toronto, ON'], country: 'ca', everyBusiness: true,
  mostPerCity: 100 }, 'app')
assert.ok('ok' in app && app.ok.mostPerCity === 100 && app.ok.country === 'CA', JSON.stringify(app))
const gb = localInputOf({ business: 'plumbers', areas: ['Manchester, North West'], country: 'UK',
  every_business: true }, 'v1')
assert.ok('ok' in gb && gb.ok.country === 'GB', 'UK is GB')

// Businesses' columns in a city table, and Contacts without its Email (the city search fills it).
assert.deepEqual(businessColumnsOf(['contacts', 'reviews'], 'cities'), ['Name', 'Categories', 'Address', 'City',
  'State', 'Zip code', 'Phone', 'Website', 'Domain', 'Email', 'Rating', 'Review count', 'Maps link', 'Search',
  'First seen', 'Contacts', 'Facebook', 'Instagram', 'LinkedIn', 'Google reviews'])
assert.deepEqual(stepSpecFor('contacts', 'cities').tool.outputs.map(o => o.columnName),
  ['Facebook', 'Instagram', 'LinkedIn'])
assert.deepEqual(stepSpecFor('contacts', 'areas').tool.outputs.map(o => o.columnName),
  ['Email', 'Facebook', 'Instagram', 'LinkedIn'])
console.log('All local-cities-pure checks passed.')
