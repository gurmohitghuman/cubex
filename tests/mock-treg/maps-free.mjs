// MapsData's free tools a city table checks with (services/local-maps-free.ts), as treg answered them on 2026-12-03:
// the category check takes any capitals and refuses plurals, the category search matches a part of a name, and the
// city search's dry run drops a city it doesn't know (refusing with 400 missing_location when none is left, and 400
// unsupported_query for a query that isn't a category). Made-up lists, a few of each.
const VALIDATE = 'mapsdata.places.categories.validate'
const SEARCH = 'mapsdata.places.categories.search'
const DRY_RUN = 'mapsdata.web.scrape.job.validate'
export const isMapsFree = id => id === VALIDATE || id === SEARCH || id === DRY_RUN

const CATEGORIES = ['Plumber', 'Plumbing', 'Plumbing supply store', 'Dentist', 'Cosmetic dentist', 'Coffee shop',
  'Coffee roastery', 'Electrician', 'Restaurant', 'Hair salon', 'Hairdresser']
const CITIES = [['Austin', 'Texas'], ['Dallas', 'Texas'], ['Toronto', 'Ontario'], ['Manchester', 'North West'],
  ['Sydney', 'New South Wales'], ['Brisbane', 'Queensland']]
const canonical = name => CATEGORIES.find(c => c.toLowerCase() === String(name ?? '').trim().toLowerCase()) ?? null

function validate(q) {
  const name = q.get('name'), country = q.get('country')
  const c = canonical(name)
  const rare = c === 'Hair salon' && country === 'uk'
  return { valid: !!c, canonical: c, suggestions: [], rare_in_country: c ? rare : null,
    local_alternatives: rare ? ['Hairdresser'] : [] }
}

function search(q) {
  const part = String(q.get('q') ?? '').toLowerCase()
  const limit = Math.max(1, Number(q.get('limit')) || 20)
  return { data: CATEGORIES.filter(c => c.toLowerCase().includes(part)).slice(0, limit)
    .map(name => ({ name, rare_in_country: false })) }
}

function dryRun(body) {
  const terms = String(body.query ?? '').split(',').map(s => s.trim()).filter(Boolean)
  const bad = terms.find(t => !canonical(t))
  if (bad || terms.length === 0) {
    return { providerStatus: 400, body: { error: { code: 'unsupported_query', field: 'query',
      message: `'${bad ?? ''}' is not a Google Maps category, so it cannot be scraped.` } } }
  }
  const known = (Array.isArray(body.cities) ? body.cities : []).flatMap(c => {
    const hit = CITIES.find(([city, state]) => city.toLowerCase() === String(c?.city ?? '').toLowerCase()
      && state.toLowerCase() === String(c?.state ?? '').toLowerCase())
    return hit ? [{ city: hit[0], state: hit[1] }] : []
  })
  if (known.length === 0) {
    return { providerStatus: 400, body: { error: { code: 'missing_location', field: 'cities', message: 'Provide at '
      + 'least one location: `states` for whole regions, or `cities` for named cities.' } } }
  }
  return { would_create: true, query_terms: terms.map(canonical), states: [...new Set(known.map(c => c.state))],
    cities: known, country: body.country ?? 'us', total_limit: body.total_limit,
    limit_basis: body.limit_basis ?? 'emails',
    clamped_to_allowance: false, warnings: [] }
}

export function mapsFreeAnswer(toolId, body, query) {
  const q = new URLSearchParams(query)
  return toolId === VALIDATE ? validate(q) : toolId === SEARCH ? search(q) : dryRun(body)
}
