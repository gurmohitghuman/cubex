// Over 200 lines: one city table made and searched, each step on the state the one before left.
// A city table (every business in each city: services/local-create.ts, local-find.ts, local-maps-free.ts,
// local-searches.ts, local-agent.ts) against the repo's mock treg, the job queue only recording (no search runs):
//   - the free checks: the words as a Google Maps category (a plural made singular, suggestions, a category rare in
//     the country), and the cities Google Maps' data doesn't know; never a paid call;
//   - making it: a kind of business that isn't a category, or a city the data lacks, is refused before anything is
//     made; then Searches (Search, City, State, Businesses found) with a row a city, Businesses with the city
//     search's columns, Reviews keeping Maps link, the city search set up and not run (one job a row, its fixed
//     inputs, results scope all, a business once by its Maps link), Contacts without Email, reviews on the Maps
//     link, the record (mode, category), one History line;
//   - Find businesses' estimate: the cities not searched yet, $0 to the holds, the most a city, the cities the data
//     lacks; the start takes only those rows; a city with a result isn't searched again; none left: refused;
//   - a row added by hand gets the table's category and its state in full before a search; an agent's answers.
import assert from 'node:assert/strict'
import { tregKit } from './token-replay-treg-kit'
const kit = await tregKit('local-cities')
const { db, uid, ok, done, idle } = kit
const { localInputOf } = await import('../../server/src/lib/local/input')
const { checkCategory, checkWords, unknownCities } = await import('../../server/src/services/local-maps-free')
const { createLocalTable } = await import('../../server/src/services/local-create')
const { estimateFindBusinesses, startFindBusinesses } = await import('../../server/src/services/local-find')
const { loadLocal, localView } = await import('../../server/src/services/local-store')
const { seedReadierFor } = await import('../../server/src/services/local-searches')
const { agentCreateLocal, agentFindBusinesses } = await import('../../server/src/services/local-agent')
const { recallChoices, rerunInput } = await import('../../server/src/lib/enrich-run-recall')
const { newestColumnRun } = await import('../../server/src/services/enrich-column')
const { appendRows } = await import('../../server/src/services/rows-write')
const { getSheetColumns } = await import('../../server/src/lib/sql-helpers')
const TREG = process.env.TREG_BASE_URL!
const mock = async () => ((await (await fetch(`${TREG}/__mock/requests`)).json()) as Array<{ path: string }>)
  .map(r => r.path.split('?')[0]).filter(p => p.startsWith('/call/'))
const billed = async () => ((await (await fetch(`${TREG}/__mock/billing`)).json()) as unknown[]).length
const reset = () => fetch(`${TREG}/__mock/reset`, { method: 'POST' })
const FREE = ['/call/mapsdata.places.categories.validate', '/call/mapsdata.places.categories.search',
  '/call/mapsdata.web.scrape.job.validate']
const onlyFree = async () => { for (const p of await mock()) assert.ok(FREE.includes(p), p) }
const runs = (sheetId: string, setupOnly: number) => db.prepare(`SELECT COUNT(*) FROM http_runs WHERE sheet_id = ?
  AND setup_only = ?`).pluck().get(sheetId, setupOnly) as number
const input = (b: Record<string, unknown>) => {
  const i = localInputOf({ every_business: true, country: 'US', ...b }, 'v1')
  if ('error' in i) throw new Error(i.error)
  return i.ok
}
const rowsOf = (sid: string) => db.prepare('SELECT data FROM rows WHERE sheet_id = ? ORDER BY row_index').pluck()
  .all(sid).map(d => JSON.parse(d as string) as Record<string, string>)
const FOUND = 'Businesses found'

await reset()
await ok('the free checks: a category from the words, suggestions, a rare one; the cities the data lacks', async () => {
  assert.deepEqual(await checkCategory(uid, 'plumbers', 'US'),
    { category: 'Plumber', suggestions: [], rare: false, alternatives: [] })
  assert.deepEqual((await checkCategory(uid, 'coffee', 'US'))?.suggestions, ['Coffee shop', 'Coffee roastery'])
  assert.deepEqual(await checkCategory(uid, 'hair salon', 'GB'),
    { category: 'Hair salon', suggestions: [], rare: true, alternatives: ['Hairdresser'] })
  // The app's words with commas: each checked; a pick for the one that isn't replaces only it; more than 3: none.
  assert.equal((await checkWords(uid, 'plumbers, dentists', 'US'))?.category, 'Plumber, Dentist')
  assert.deepEqual(await checkWords(uid, 'plumbers, coffee, dentists', 'US'), { category: null, not: 'coffee',
    suggestions: ['Plumber, Coffee shop, dentists', 'Plumber, Coffee roastery, dentists'], rare: false,
    alternatives: [] })
  assert.equal(await checkWords(uid, 'a, b, c, d', 'US'), null)
  assert.deepEqual(await unknownCities(uid, 'Plumber', 'US', [{ city: 'Austin', state: 'Texas' },
    { city: 'Austn', state: 'Texas' }]), [{ city: 'Austn', state: 'Texas' }])
  assert.deepEqual(await unknownCities(uid, 'Plumber', 'US', [{ city: 'Nowhere', state: 'Texas' }]),
    [{ city: 'Nowhere', state: 'Texas' }], 'none known: the dry run refuses, and every city is named')
  assert.equal(await unknownCities(uid, 'Plumbers', 'US', [{ city: 'Austin', state: 'Texas' }]), null,
    'a query the dry run refuses: no check')
  await onlyFree()
  assert.equal(await billed(), 0)
})

await ok('making it: a word that isn\'t a category, or a city the data lacks, is refused and nothing is made',
  async () => {
    const tables = () => db.prepare('SELECT COUNT(*) FROM tables').pluck().get() as number
    const before = tables()
    const notOne = await createLocalTable(uid, input({ business: 'coffee', areas: ['Austin, TX'] }))
    assert.ok('fail' in notOne, JSON.stringify(notOne))
    assert.match(notOne.message, /^"coffee" isn't a Google Maps category.*Coffee shop, Coffee roastery\. Send one/)
    const noCity = await createLocalTable(uid, input({ business: 'plumbers', areas: ['Austn, TX', 'Austin, TX'] }))
    assert.ok('fail' in noCity, JSON.stringify(noCity))
    assert.equal(noCity.message, 'Google Maps\' data has no "Austn, Texas": check the spelling, or use the city a '
      + 'suburb belongs to.')
    const each = await createLocalTable(uid, input({ business: 'plumbers, coffee', areas: ['Austin, TX'] }))
    assert.ok('fail' in each && /^"coffee" isn't a Google Maps category/.test(each.message), JSON.stringify(each))
    const many = await createLocalTable(uid, input({ business: 'x', category: 'Plumber, Dentist, Electrician, Cafe',
      areas: ['Austin, TX'] }))
    assert.ok('fail' in many && /at most 3 categories/.test(many.message), JSON.stringify(many))
    assert.equal(tables(), before)
    await onlyFree()
  })

await reset()
const made = await createLocalTable(uid, input({ business: 'plumbers', areas: ['Austin, TX', 'Dallas, Texas'],
  steps: ['contacts', 'reviews'], most_per_city: 250 }))
assert.ok('ok' in made, JSON.stringify(made))
const t = made.ok
const run = (sheet: string, column: string) => newestColumnRun(sheet, uid, column)!.config

await ok('the sheets: a city a row, the city search\'s columns, Reviews on the Maps link, nothing run', async () => {
  assert.equal(t.tableName, 'Local: plumbers in Austin and 1 more city')
  assert.deepEqual(getSheetColumns(t.searchesSheetId, uid), ['Search', 'City', 'State', FOUND])
  assert.deepEqual(rowsOf(t.searchesSheetId).map(r => [r.Search, r.City, r.State]),
    [['Plumber', 'Austin', 'Texas'], ['Plumber', 'Dallas', 'Texas']])
  assert.deepEqual(getSheetColumns(t.businessesSheetId, uid), ['Name', 'Categories', 'Address', 'City', 'State',
    'Zip code', 'Phone', 'Website', 'Domain', 'Email', 'Rating', 'Review count', 'Maps link', 'Search', 'First seen',
    'Contacts', 'Facebook', 'Instagram', 'LinkedIn', 'Google reviews'])
  assert.deepEqual(getSheetColumns(t.reviewsSheetId!, uid), ['Business', 'Maps link', 'Stars', 'Review', 'Date',
    'Reviewer', 'Owner reply'])
  assert.equal(runs(t.searchesSheetId, 2), 1)
  assert.equal(runs(t.searchesSheetId, 0) + runs(t.businessesSheetId, 0), 0)
  await onlyFree()
  const words = db.prepare('SELECT description FROM column_descriptions WHERE sheet_id = ? AND column_name = ?')
    .pluck()
  assert.match(words.get(t.businessesSheetId, 'Email') as string, /found by the city search/)
  assert.match(words.get(t.searchesSheetId, 'State') as string, /in full or short/)
})

await ok('the city search: one job a row, its fixed inputs, every business, a business once by its Maps link', () => {
  const c = run(t.searchesSheetId, FOUND)
  const e = c.enrichment
  const r = recallChoices(c, FOUND)
  assert.equal(e.toolId, 'mapsdata.web.scrape.job.start')
  assert.deepEqual(r.inputs.query, { column: 'Search' })
  assert.deepEqual(r.inputs.cities, { value: '[{"city":"{{City}}","state":"{{State}}"}]' })
  assert.deepEqual([r.inputs.country, r.inputs.total_limit, r.inputs.max_emails_per_company, r.inputs.include_variants],
    [{ value: 'us' }, { value: '250' }, { value: '1' }, { value: 'false' }])
  assert.deepEqual(r.resultsInputs, { scope: 'all' })
  assert.deepEqual([e.list.itemsPath, e.list.keep, e.list.dedupe], ['$.results', true, { path: '$.google_maps_url' }])
  assert.deepEqual(e.list.fields.find((f: { columnName: string }) => f.columnName === 'Email'),
    { path: '$.email', columnName: 'Email' })
  // City only: "Dallas, TX" in City gets its State as the search seeds it, after the rule is read.
  assert.equal(c.runIf, '{{City}} is not empty')
  // Its hold: 250 leads at $0.0019, a row's most.
  assert.equal(e.maxCostPerRowUsd, 0.475)
  const contacts = run(t.businessesSheetId, 'Contacts').enrichment
  assert.ok(!JSON.stringify(contacts.outputs ?? contacts).includes('"Email"'), 'Contacts leaves Email alone')
  const reviews = recallChoices(run(t.businessesSheetId, 'Google reviews'), 'Google reviews')
  assert.deepEqual(reviews.inputs.place, { column: 'Maps link' })
  assert.ok(reviews.list!.copy.some(x => x.from === 'Maps link' && x.to === 'Maps link'))
})

await ok('the record and its History line', () => {
  const v = localView(loadLocal(uid, t.id)!)
  assert.deepEqual([v.mode, v.business, v.category, v.country], ['cities', 'plumbers', 'Plumber', 'US'])
  const lines = db.prepare(`SELECT summary FROM sheet_changes WHERE sheet_id IN (SELECT id FROM sheets
    WHERE table_id = ?)`).pluck().all(t.tableId)
  assert.deepEqual(lines, ['Made the local business table for every "Plumber" in Austin, Texas; Dallas, Texas'])
})

let high = 0
await ok('Find businesses\' estimate: the cities not searched, $0 to the holds, the cities the data lacks',
  async () => {
  await reset()
  const e = await estimateFindBusinesses(uid, loadLocal(uid, t.id)!)
  assert.ok('ok' in e, JSON.stringify(e))
  assert.deepEqual(e.ok, { mode: 'cities', column: FOUND, searches: 2, highUsd: 0.95, priceKnown: true,
    businessesUpTo: null, lowUsd: 0, emailsUpTo: 500, mostPerCity: 250, unknownCities: [] })
  high = e.ok.highUsd
  // A row added by hand with a city the data lacks (its state short): named, as the search would send it.
  assert.ok('ok' in appendRows(t.searchesSheetId, uid, [{ City: 'Austn', State: 'tx' }]))
  const again = await estimateFindBusinesses(uid, loadLocal(uid, t.id)!)
  assert.ok('ok' in again, JSON.stringify(again))
  assert.deepEqual([again.ok.searches, again.ok.unknownCities], [3, ['Austn, Texas']])
  // "City, ST" in City and no State: counted, and checked as its search will send it (split, the state in full).
  // A City with no state at all: counted (its search fails, free) and named.
  assert.ok('ok' in appendRows(t.searchesSheetId, uid, [{ City: 'Houston, TX' }, { City: 'Waco' }]))
  const split = await estimateFindBusinesses(uid, loadLocal(uid, t.id)!)
  assert.ok('ok' in split, JSON.stringify(split))
  assert.deepEqual([split.ok.searches, split.ok.unknownCities], [5, ['Austn, Texas', 'Houston, Texas',
    'Waco (no state)']])
  await onlyFree()
  assert.equal(await billed(), 0)
  db.prepare(`DELETE FROM rows WHERE sheet_id = ? AND json_extract(data, '$.City') IN ('Austn', 'Houston, TX', 'Waco')`)
    .run(t.searchesSheetId)
})

await ok('the start: only the cities with no result; then none left is refused in plain words', async () => {
  const out = await startFindBusinesses(uid, loadLocal(uid, t.id)!, { maxCostUsd: high, timeZone: 'UTC' })
  assert.ok('ok' in out, JSON.stringify(out))
  await idle(t.searchesSheetId)
  const started = JSON.parse(db.prepare(`SELECT config FROM http_runs WHERE id = ?`).pluck()
    .get(out.ok.run_id) as string).enrichment
  assert.equal(started.rows.status, 'no_result')
  // The run ends with Austin searched and Dallas failed: Find businesses would search Dallas only.
  db.prepare(`UPDATE http_runs SET status = 'completed' WHERE id = ?`).run(out.ok.run_id)
  const set = db.prepare(`UPDATE rows SET data = json_set(data, '$."${FOUND}"', ?) WHERE sheet_id = ?
    AND json_extract(data, '$.City') = ?`)
  set.run('➕ 157 rows added', t.searchesSheetId, 'Austin')
  set.run('❌ The provider\'s job failed.', t.searchesSheetId, 'Dallas')
  const e = await estimateFindBusinesses(uid, loadLocal(uid, t.id)!)
  assert.ok('ok' in e && e.ok.searches === 1 && e.ok.highUsd === 0.475, JSON.stringify(e))
  set.run('➕ 80 rows added', t.searchesSheetId, 'Dallas')
  const none = await startFindBusinesses(uid, loadLocal(uid, t.id)!, { maxCostUsd: high })
  assert.ok('fail' in none, JSON.stringify(none))
  assert.match(none.message, /^Every city on Searches was searched already\. Add a city row .* bought again\)\.$/)
})

await ok('a row added by hand: the table\'s category, its state in full, "City, ST" split', () => {
  const recalled = recallChoices(run(t.searchesSheetId, FOUND), FOUND)
  const all = { mode: 'all' as const, status: 'any' as const, test: null, rowIndexes: null }
  const ready = seedReadierFor(uid, t.searchesSheetId, rerunInput(recalled, all, 1))!
  assert.deepEqual(ready.cells({ City: 'Houston', State: 'tx' }), { Search: 'Plumber', State: 'Texas' })
  assert.deepEqual(ready.cells({ Search: 'Electrician', City: 'Houston, TX' }), { City: 'Houston', State: 'Texas' })
  assert.equal(ready.cells({ Search: 'Electrician', City: 'Houston', State: 'Texas' }), null)
})

await ok('an agent: the city table\'s answer, and its estimate\'s city fields', async () => {
  const made = await agentCreateLocal(uid, { action: 'create', business: 'dentists', every_business: true,
    areas: ['Toronto, ON'], country: 'CA', steps: [] })
  assert.ok('ok' in made, JSON.stringify(made))
  const a = made.ok as Record<string, unknown>
  assert.deepEqual([a.mode, a.category, a.most_per_city, a.areas], ['cities', 'Dentist', 500, ['Toronto, Ontario']])
  assert.match(String(a.next), /each city of Searches not searched yet/)
  const est = await agentFindBusinesses(uid, 'token-1', a.id, { estimateOnly: true })
  assert.ok('ok' in est, JSON.stringify(est))
  const j = est.ok as Record<string, unknown>
  assert.deepEqual([j.mode, j.searches, j.businesses_up_to, j.emails_up_to, j.most_per_city, j.low_usd, j.high_usd,
    j.unknown_cities], ['cities', 1, null, 500, 500, 0, 0.95, []])
  const rank = await agentCreateLocal(uid, { business: 'dentists', every_business: true, areas: ['Toronto, ON'],
    country: 'CA', steps: ['maps_rank'] })
  assert.ok('fail' in rank && /^maps_rank needs/.test(rank.message))
})

await done()
