// The results file of mapsdata.web.scrape.job.results (async-jobs.mjs), as a paid check of 2026-12-02 saw it laid
// out: text/csv, these columns in this order, scope emails holding only leads with an email. The businesses are
// made up. No imports, so specs and unit tests can serve one without loading the mock.
// A file of n businesses, each with an email; a city's file (place) names its businesses after the city and adds
// noEmail more without one (scope all: every business), and shared adds one the next city's file has too. A city
// file's city cell is the town with its state's short form, as a paid check of 2026-12-03 saw it ("Austin, TX"; some
// empty), from place.short.
export const LEAD_COLUMNS = ['query', 'name', 'phone', 'review_count', 'rating', 'categories', 'city', 'state',
  'website', 'domain', 'email', 'address', 'business_status', 'claimed', 'working_hours', 'google_maps_url',
  'zip_code', 'keyword_match']
export function leadsCsv(n, query = 'Plumber', place = null) {
  const cell = (v) => (/[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v)
  const city = place?.city ?? 'Austin', state = place?.state ?? 'Texas'
  const cityCell = place?.short ? `${city}, ${place.short}` : city
  const slug = place ? city.toLowerCase().replace(/[^a-z0-9]+/g, '') : ''
  const lead = (k, name, withEmail, key) => {
    const domain = `${slug || 'plumber'}${slug ? `plumber${k}` : k}.example`
    return [query, name, `+1 512-555-${String(100 + k).padStart(4, '0')}`, String(10 + k),
      (4 + (k % 10) / 10).toFixed(1), 'Plumber, Water heater installation', cityCell, state, `https://${domain}/`,
      domain, withEmail ? `office@${domain}` : '', `${100 + k} Example St, ${place ? city : 'Austin, TX 78701'}`,
      'OPERATIONAL', 'true',
      'Mon-Fri: 8 AM-6 PM', `https://maps.example/place/${key}`, '78701', 'true']
  }
  const rows = Array.from({ length: n + (place?.noEmail ?? 0) }, (_, i) => lead(i + 1,
    `${place ? city : 'Example'} Plumbing ${i + 1}`, i < n, slug ? `${slug}-${i + 1}` : String(i + 1)))
  if (place?.shared) rows.push(lead(99, 'Statewide Plumbing', true, 'statewide'))
  return [LEAD_COLUMNS, ...rows].map(r => r.map(cell).join(',')).join('\n') + '\n'
}
