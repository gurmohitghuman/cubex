// Over 200 lines: one table made and searched, each step on the state the one before left.
// A local business table (services/local-create.ts, local-find.ts, local-agent.ts, local-options.ts) against the
// repo's mock treg, the job queue only recording (no search runs):
//   - the body: a kind of business, areas and a country needed; the country's name added once; Contacts by
//     default and brought along by the steps that read its links; filters checked;
//   - making it: Searches with a row per area and its list column (set up, not run), Businesses with the search's
//     columns, the Domain formula and each step picked (set up, not run), Reviews, a Matches view made active,
//     the record, one History line; nothing paid called and no run;
//   - Find businesses' estimate: free, one search an area at Crawl4AI's price; a start under its most is refused
//     with the estimate now and starts nothing; at its most, one run keeping the businesses found before, First
//     seen this day, the businesses read at $.rows; a search still going refuses the next one;
//   - the options' prices; an agent's find is an estimate unless estimate_only is false, then needs its most;
//     the table is found by any of its sheets, and not once it's in the trash; an area added as a row gets the
//     table's business and country before a search.
import assert from 'node:assert/strict'
import { tregKit } from './token-replay-treg-kit'
const kit = await tregKit('local-businesses')
const { db, uid, ok, done } = kit
const { localInputOf } = await import('../../server/src/lib/local/input')
const { areaIn, readySearch } = await import('../../server/src/lib/local/areas')
const { createLocalTable } = await import('../../server/src/services/local-create')
const { estimateFindBusinesses, startFindBusinesses } = await import('../../server/src/services/local-find')
const { loadLocal, localForSheet } = await import('../../server/src/services/local-store')
const { localOptions } = await import('../../server/src/services/local-options')
const { seedReadierFor } = await import('../../server/src/services/local-searches')
const { recallChoices, rerunInput } = await import('../../server/src/lib/enrich-run-recall')
const { newestColumnRun } = await import('../../server/src/services/enrich-column')
const { appendRows } = await import('../../server/src/services/rows-write')
const { agentFindBusinesses } = await import('../../server/src/services/local-agent')
const { getSheetColumns } = await import('../../server/src/lib/sql-helpers')
const { trashTable } = await import('../../server/src/services/trash-sheets')
const TREG = process.env.TREG_BASE_URL!
const calls = async () => ((await (await fetch(`${TREG}/__mock/requests`)).json()) as Array<{ path: string }>)
  .map(r => r.path).filter(p => p.startsWith('/call/'))
const resetCalls = () => fetch(`${TREG}/__mock/reset`, { method: 'POST' })
const runs = (sheetId: string, setupOnly: number) => db.prepare(`SELECT COUNT(*) FROM http_runs WHERE sheet_id = ?
  AND setup_only = ?`).pluck().get(sheetId, setupOnly) as number
const input = (b: Record<string, unknown>) => {
  const i = localInputOf(b, 'v1')
  if ('error' in i) throw new Error(i.error)
  return i.ok
}
const refusal = (b: Record<string, unknown>) => { const i = localInputOf(b, 'v1'); return 'error' in i ? i.error : '' }
const { nowDate } = await import('../../server/src/lib/clock')
const day = () => nowDate().toISOString().slice(0, 10)

await ok('the body: business, areas and country needed; the country added once; Contacts by default', () => {
  assert.match(refusal({ areas: ['Sydney'], country: 'AU' }), /^business is required/)
  assert.match(refusal({ business: 'plumbers', areas: ['Sydney'] }), /^country is required/)
  assert.match(refusal({ business: 'plumbers', areas: ['Sydney'], country: 'ZZ' }), /^country "ZZ" isn't a country/)
  assert.match(refusal({ business: 'plumbers', areas: [], country: 'AU' }), /areas lists 1 to 25 places/)
  assert.match(refusal({ business: 'plumbers', areas: ['x'], country: 'AU', steps: ['dance'] }), /steps lists any/)
  assert.match(refusal({ business: 'plumbers', areas: ['x'], country: 'AU', min_rating: 6 }), /min_rating must be/)
  assert.match(refusal({ business: 'plumbers', areas: ['x'], country: 'AU', minRating: 4 }), /Unknown field minRating/)
  // The same area twice, whatever its capitals, is searched (and paid for) once.
  const i = input({ business: '  plumbers ', areas: ['Sydney', 'Bondi, Australia', 'sydney', 'Bondi,'],
    country: 'au' })
  assert.deepEqual([i.business, i.areas, i.country, i.steps, i.noWebsite, i.minRating],
    ['plumbers', ['Sydney, Australia', 'Bondi, Australia'], 'AU', ['contacts'], false, null])
  assert.deepEqual(input({ business: 'x', areas: ['y'], country: 'US', steps: ['meta_ads', 'reviews'] }).steps,
    ['contacts', 'meta_ads', 'reviews'], 'Meta ads reads the Facebook link Contacts finds')
  assert.deepEqual(input({ business: 'x', areas: ['y'], country: 'US', steps: [] }).steps, [])
  assert.equal(areaIn('Austin, TX', 'US', 'United States'), 'Austin, TX, United States')
  assert.equal(areaIn('Leeds, GB', 'GB', 'United Kingdom'), 'Leeds, GB')
  assert.equal(areaIn('Sydney,', 'AU', 'Australia'), 'Sydney, Australia')
  assert.equal(areaIn(' Sydney ,NSW,, ', 'AU', 'Australia'), 'Sydney, NSW, Australia')
  assert.equal(areaIn('Auckland, New Zealand', 'AU', 'Australia'), 'Auckland, New Zealand')
  assert.equal(areaIn('Leeds, UK', 'GB', 'United Kingdom'), 'Leeds, UK')
  assert.equal(areaIn('Boston, U.S.A.', 'US', 'United States'), 'Boston, U.S.A.')
  assert.equal(areaIn('Denver, CO', 'US', 'United States'), 'Denver, CO, United States', 'CO: a state, not Colombia')
  // A row added by hand: an empty Search takes the table's business, the area gets the country; no area: nothing.
  const t0 = { business: 'plumbers', country: 'AU' }
  assert.deepEqual(readySearch({ search: '', area: 'Manly' }, t0), { search: 'plumbers', area: 'Manly, Australia' })
  assert.deepEqual(readySearch({ search: 'electricians', area: 'Manly, Australia' }, t0), null)
  assert.deepEqual(readySearch({ search: null, area: '  ' }, t0), null)
})

await resetCalls()
const made = await createLocalTable(uid, input({
  business: 'plumbers', areas: ['Sydney', 'Bondi'], country: 'AU',
  steps: ['contacts', 'facebook', 'instagram', 'meta_ads', 'reviews', 'maps_rank'], no_website: true, min_rating: 4.5,
}))
assert.ok('ok' in made, JSON.stringify(made))
const t = made.ok
const sheetNames = () => db.prepare('SELECT name FROM sheets WHERE table_id = ? ORDER BY position').pluck()
  .all(t.tableId) as string[]

await ok('making it: the sheets, an area a row, every run column set up and none run, nothing called', async () => {
  assert.equal(t.tableName, 'Local: plumbers in Sydney and 1 more area')
  assert.deepEqual(sheetNames(), ['Searches', 'Businesses', 'Reviews'])
  assert.deepEqual(getSheetColumns(t.searchesSheetId, uid), ['Search', 'Area', 'Businesses found'])
  const rows = db.prepare('SELECT data FROM rows WHERE sheet_id = ? ORDER BY row_index').pluck()
    .all(t.searchesSheetId).map(d => JSON.parse(d as string))
  assert.deepEqual(rows.map(r => [r.Search, r.Area]), [['plumbers', 'Sydney, Australia'],
    ['plumbers', 'Bondi, Australia']])
  assert.equal(runs(t.searchesSheetId, 2), 1)
  assert.equal(runs(t.businessesSheetId, 2), 6, 'five one-answer steps and the reviews list')
  assert.equal(runs(t.searchesSheetId, 0) + runs(t.businessesSheetId, 0), 0)
  assert.deepEqual(await calls(), [])
})

await ok('Businesses: the search\'s columns, Domain, the copies, each step\'s; Reviews\' columns', () => {
  assert.deepEqual(getSheetColumns(t.businessesSheetId, uid), ['Name', 'Categories', 'Address', 'Phone', 'Website',
    'Domain', 'Rating', 'Review count', 'Maps link', 'Place id', 'Latitude', 'Longitude', 'Search', 'First seen',
    'Contacts', 'Email', 'Facebook', 'Instagram', 'LinkedIn', 'Facebook link', 'Instagram link', 'Facebook page',
    'Facebook followers',
    'Facebook email', 'Instagram account', 'Instagram followers', 'Instagram posts', 'Meta ads', 'Meta ad',
    'Meta ad link', 'Google reviews', 'Rank check', 'Maps rank'])
  assert.deepEqual(getSheetColumns(t.reviewsSheetId!, uid),
    ['Business', 'Place id', 'Stars', 'Review', 'Date', 'Reviewer', 'Owner reply'])
  const formulas = db.prepare('SELECT column_name FROM formula_columns WHERE sheet_id = ?').pluck()
  assert.deepEqual(formulas.all(t.businessesSheetId), ['Domain', 'Facebook link', 'Instagram link'])
  const words = db.prepare(`SELECT description FROM column_descriptions WHERE sheet_id = ? AND column_name = ?`)
    .pluck()
  assert.match(words.get(t.reviewsSheetId, 'Place id') as string, /business reviewed/)
  const run = (column: string) => JSON.parse(db.prepare(`SELECT config FROM http_runs WHERE sheet_id = ?
    AND master_column_name = ?`).pluck().get(t.businessesSheetId, column) as string)
  const cfg = (column: string) => run(column).enrichment
  assert.equal(cfg('Contacts').toolId, 'crawl4ai.companies.enrich')
  // Crawl4AI's company lookup says its 404 means "no such record": the run keeps that, so its 404s read Not found.
  assert.deepEqual(cfg('Contacts').toolSnapshot.missStatuses, [404])
  assert.equal(cfg('Facebook page').toolSnapshot.missStatuses, undefined)
  assert.match(JSON.stringify(run('Contacts').runIf), /Domain/)
  // The social steps read the link formulas, so a business whose Website is its Facebook page gets them too.
  assert.match(JSON.stringify(run('Meta ads').runIf), /Facebook link/)
  assert.match(JSON.stringify(run('Instagram account').runIf), /Instagram link/)
  assert.match(JSON.stringify(run('Facebook page')), /\{\{Facebook link\}\}/)
  assert.equal(cfg('Google reviews').list.itemsPath, '$.rows')
  assert.equal(cfg('Google reviews').list.destSheetId, t.reviewsSheetId)
  const search = JSON.parse(db.prepare('SELECT config FROM http_runs WHERE sheet_id = ?').pluck()
    .get(t.searchesSheetId) as string).enrichment
  assert.deepEqual([search.toolId, search.list.itemsPath, search.list.maxItems, search.list.keep],
    ['crawl4ai.google.serp.maps', '$.rows', 100, true])
  // An area added as a row searches: the run reads Area, not Search.
  assert.match(JSON.stringify(JSON.parse(db.prepare('SELECT config FROM http_runs WHERE sheet_id = ?').pluck()
    .get(t.searchesSheetId) as string).runIf), /\{\{Area\}\} is not empty/)
})

// The active view's filters live on the sheet (lib/views/filters.ts).
const view = (sheetId: string) => db.prepare(`SELECT v.name, s.empty_filter, s.column_filters, s.row_filter
  FROM sheets s JOIN sheet_views v ON v.id = s.active_view_id WHERE s.id = ?`).get(sheetId) as
  { name: string } | undefined
await ok('a Matches view, active, with the filters; the record; one History line', () => {
  const v = view(t.businessesSheetId)
  assert.equal(v?.name, 'Matches')
  assert.match(JSON.stringify(v), /Domain[\s\S]*Rating|Rating[\s\S]*Domain/)
  const rec = loadLocal(uid, t.id)!
  assert.deepEqual([rec.business, rec.country, rec.no_website, rec.min_rating], ['plumbers', 'AU', 1, 4.5])
  const lines = db.prepare(`SELECT action, summary FROM sheet_changes WHERE sheet_id IN (SELECT id FROM sheets
    WHERE table_id = ?)`).all(t.tableId) as Array<{ action: string; summary: string }>
  assert.deepEqual(lines, [{ action: 'local_created',
    summary: 'Made the local business table for "plumbers" in Sydney, Australia; Bondi, Australia' }])
})

let high = 0
await ok('Find businesses\' estimate: free, one search an area at Crawl4AI\'s price', async () => {
  await resetCalls()
  const e = await estimateFindBusinesses(uid, loadLocal(uid, t.id)!)
  assert.ok('ok' in e, JSON.stringify(e))
  assert.deepEqual([e.ok.column, e.ok.searches, e.ok.businessesUpTo, e.ok.highUsd, e.ok.priceKnown],
    ['Businesses found', 2, 200, 0.00046, true])
  high = e.ok.highUsd
  assert.deepEqual(await calls(), [])
  assert.equal(runs(t.searchesSheetId, 0), 0)
})

await ok('a start under its most is refused with the estimate now, and starts nothing', async () => {
  const out = await startFindBusinesses(uid, loadLocal(uid, t.id)!, { maxCostUsd: high / 2 })
  assert.ok('fail' in out && out.fail === 'over_ceiling' && out.estimate, JSON.stringify(out))
  assert.match(out.message, /^Finding businesses could now cost up to \$/)
  assert.equal(runs(t.searchesSheetId, 0), 0)
})

await ok('at its most: one run keeping the businesses found before, First seen the day each is added', async () => {
  const before = day()
  const out = await startFindBusinesses(uid, loadLocal(uid, t.id)!, { maxCostUsd: high, timeZone: 'UTC' })
  assert.ok('ok' in out, JSON.stringify(out))
  // The server's day (its clock), which a run across midnight may move on.
  assert.ok([before, day()].includes(out.ok.day), out.ok.day)
  assert.equal(runs(t.searchesSheetId, 0), 1)
  const e = JSON.parse(db.prepare('SELECT config FROM http_runs WHERE sheet_id = ? AND setup_only = 0').pluck()
    .get(t.searchesSheetId) as string).enrichment
  assert.equal(e.list.keep, true)
  assert.equal(e.list.itemsPath, '$.rows')
  assert.deepEqual(e.list.copy.filter((c: { from: string }) => c.from === '').map(({ id: _, ...c }: any) => c),
    [{ from: '', to: 'First seen', day: 'UTC', stamp: true }])
  assert.ok(e.list.copy.some((c: { from: string; to: string }) => c.from === 'Search' && c.to === 'Search'))
  assert.ok(typeof e.spendLimitUsd === 'number' && e.spendLimitUsd > 0)
})

await ok('a search still going refuses the next Find businesses', async () => {
  const again = await estimateFindBusinesses(uid, loadLocal(uid, t.id)!)
  assert.ok('fail' in again && again.fail === 'conflict', JSON.stringify(again))
  assert.match(again.message, /"Businesses found" is still searching/)
})

await ok('the options: a search\'s price, a city search\'s hold a lead and each step\'s', async () => {
  const o = await localOptions()
  assert.ok('ok' in o, JSON.stringify(o))
  assert.deepEqual(o.ok, { searchUsd: 0.00023, cityLeadUsd: 0.0019, steps: { contacts: 0.00115, facebook: 0.00135,
    instagram: 0.00084, meta_ads: 0.00165, reviews: 0.00014, maps_rank: 0.0064 } })
})

await ok('an agent\'s find: an estimate by default, then it needs its most; any sheet finds the table', async () => {
  const fresh = await createLocalTable(uid, input({ business: 'cafes', areas: ['Leeds'], country: 'GB', steps: [] }))
  assert.ok('ok' in fresh, JSON.stringify(fresh))
  const s = fresh.ok
  assert.deepEqual(getSheetColumns(s.businessesSheetId, uid).slice(-3), ['Longitude', 'Search', 'First seen'])
  assert.equal(s.reviewsSheetId, null)
  const est = await agentFindBusinesses(uid, 'token-1', s.businessesSheetId, { estimateOnly: undefined })
  assert.ok('ok' in est && est.ok.estimate_only === true && est.ok.high_usd === 0.00023, JSON.stringify(est))
  const none = await agentFindBusinesses(uid, 'token-1', s.id, { estimateOnly: false })
  assert.ok('fail' in none && /needs max_cost_usd/.test(none.message), JSON.stringify(none))
  assert.equal(runs(s.searchesSheetId, 0), 0)
  for (const id of [s.id, s.searchesSheetId, s.businessesSheetId]) assert.equal(loadLocal(uid, id)?.id, s.id, id)
  // An area added as a row: a search's start judges (and writes) its Search as the table's business and its area
  // with the country; one with both is as it is.
  assert.ok('ok' in appendRows(s.searchesSheetId, uid, [{ Area: 'York' }, { Search: 'bakeries', Area: 'Hull, UK' }]))
  const found = 'Businesses found'
  const recalled = recallChoices(newestColumnRun(s.searchesSheetId, uid, found)!.config, found)
  const all = { mode: 'all' as const, status: 'any' as const, test: null, rowIndexes: null }
  const ready = seedReadierFor(uid, s.searchesSheetId, rerunInput(recalled, all, 1))!
  assert.deepEqual(ready.cells({ Area: 'York' }), { Search: 'cafes', Area: 'York, United Kingdom' })
  assert.equal(ready.cells({ Search: 'bakeries', Area: 'Hull, UK' }), null)
  assert.equal((await estimateFindBusinesses(uid, loadLocal(uid, s.id)!) as { ok: { searches: number } }).ok.searches,
    3)
  assert.equal(localForSheet(uid, t.reviewsSheetId!)?.id, t.id, 'another table\'s sheet finds that table')
  assert.equal(loadLocal(uid, 'not-a-table'), undefined)
  assert.ok('ok' in trashTable(uid, s.tableId))
  assert.equal(loadLocal(uid, s.id), undefined, 'a table in the trash is gone')
})

await done()
