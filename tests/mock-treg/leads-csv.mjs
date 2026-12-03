// The results file of mapsdata.web.scrape.job.results (async-jobs.mjs), as a paid check of 2026-12-02 saw it laid
// out: text/csv, these columns in this order, scope emails holding only leads with an email. The businesses are
// made up. No imports, so specs and unit tests can serve one without loading the mock.
// A file of n businesses, each with an email.
export const LEAD_COLUMNS = ['query', 'name', 'phone', 'review_count', 'rating', 'categories', 'city', 'state',
  'website', 'domain', 'email', 'address', 'business_status', 'claimed', 'working_hours', 'google_maps_url',
  'zip_code', 'keyword_match']
export function leadsCsv(n, query = 'Plumber') {
  const cell = (v) => (/[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v)
  const rows = Array.from({ length: n }, (_, i) => {
    const k = i + 1
    const domain = `plumber${k}.example`
    return [query, `Example Plumbing ${k}`, `+1 512-555-${String(100 + k).padStart(4, '0')}`, String(10 + k),
      (4 + (k % 10) / 10).toFixed(1), 'Plumber, Water heater installation', 'Austin', 'Texas', `https://${domain}/`,
      domain, `office@${domain}`, `${100 + k} Example St, Austin, TX 78701`, 'OPERATIONAL', 'true',
      'Mon-Fri: 8 AM-6 PM', `https://maps.example/place/${k}`, '78701', 'true']
  })
  return [LEAD_COLUMNS, ...rows].map(r => r.map(cell).join(',')).join('\n') + '\n'
}
