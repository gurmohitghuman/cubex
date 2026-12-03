import { test, expect } from '@playwright/test'
import { authedApi, makeAccessToken } from './helpers'
import { mcpClient, call, callError } from './helpers-mcp'
import { column, waitSetup } from './helpers-setups'
import { MOCK_TEAM_KEY, setTregKey } from './helpers-treg'

// A local business table over MCP (local_businesses) and REST, against the mock treg's local tools (made-up
// businesses, tests/mock-treg/local.mjs): create is free and runs nothing; find_businesses is an estimate first,
// refused without max_cost_usd, then one run adds each area's businesses, the one both areas find once, with
// Domain worked out (empty for a Facebook page or no website) and First seen the server's day; the Matches view
// keeps the ones with no website. Running it again adds none twice. The steps run through run_columns: Contacts
// fills the email from the website (a domain Crawl4AI doesn't know reads "Not found", free; no website, not run),
// Facebook page runs on the page Contacts found and on a business whose Website is its Facebook page, and Google
// reviews adds each business's reviews to Reviews. An area added as a row with only its Area is searched next
// time, its Search and country filled in.
const sorted = (v: unknown[]) => v.map(String).sort()

test('local_businesses: create, find businesses, find again, run the steps, add an area', async () => {
  test.setTimeout(180_000)
  const api = await authedApi()
  await setTregKey(api, MOCK_TEAM_KEY)
  const client = await mcpClient(await makeAccessToken(api, ['read', 'write', 'run'], 'local-businesses'))
  const made = await call(client, 'local_businesses', { action: 'create', business: 'plumbers',
    areas: ['Sydney', 'Bondi', 'SYDNEY'], country: 'AU', steps: ['facebook', 'reviews'], no_website: true })
  expect(made.table_name).toMatch(/^Local: plumbers in Sydney and 1 more area/)
  expect(made.areas).toEqual(['Sydney, Australia', 'Bondi, Australia'])
  expect(made.steps).toEqual(['contacts', 'facebook', 'reviews'])
  expect(made.next).toMatch(/Nothing was searched yet/)
  const searches = made.searches_sheet_id, businesses = made.businesses_sheet_id, reviews = made.reviews_sheet_id
  expect(await call(client, 'local_businesses', { action: 'get', id: businesses })).toMatchObject({ id: made.id })

  const estimate = () => call(client, 'local_businesses', { action: 'find_businesses', id: made.id })
  const est = await estimate()
  expect([est.estimate_only, est.searches, est.businesses_up_to, est.high_usd]).toEqual([true, 2, 200, 0.00046])
  expect(await callError(client, 'local_businesses', { action: 'find_businesses', id: made.id,
    estimate_only: false })).toMatch(/needs max_cost_usd/)

  // First seen is the server's day (its own clock), as find_businesses answers it.
  const find = async (most: number): Promise<string> => {
    const found = await call(client, 'local_businesses', { action: 'find_businesses', id: made.id,
      estimate_only: false, max_cost_usd: most })
    expect(found.day).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    await expect.poll(async () => (await call(client, 'get_run', { action: 'status', run_type: 'enrichment',
      run_id: found.run_id })).status, { timeout: 30_000 }).toBe('completed')
    return found.day
  }
  const today = await find(est.high_usd)
  const names = [1, 2, 3, 4].flatMap(n => [`Sydney plumbers ${n}`, `Bondi plumbers ${n}`])
  const matchNames = sorted(names.filter(n => /[23]$/.test(n)))
  // Every row through read_rows: the app opens Businesses on the Matches view, which hides the ones with a website.
  const rowsOf = async (sheet: string) =>
    (await call(client, 'read_rows', { sheet_id: sheet, include_status: true })).rows.map((r: any) => r.data)
  const valueOf = (c: any) => (c && typeof c === 'object' ? c.value : c) ?? ''
  const col = async (sheet: string, name: string) => (await rowsOf(sheet)).map((d: any) => valueOf(d[name]))
  const cellOf = async (name: string, column: string) =>
    (await rowsOf(businesses)).find((d: any) => d.Name === name)?.[column]
  // A list run's rows are added just after it ends (the drain), so they're waited for.
  await expect.poll(async () => sorted(await col(businesses, 'Name')), { timeout: 15_000 })
    .toEqual(sorted([...names, 'Citywide plumbers']))
  expect(await col(businesses, 'First seen')).toEqual(Array(9).fill(today))
  expect(await col(businesses, 'Search')).toEqual(Array(9).fill('plumbers'))
  const domainOf = async (name: string) => valueOf(await cellOf(name, 'Domain'))
  await expect.poll(() => domainOf('Sydney plumbers 1'), { timeout: 15_000 }).toBe('sydneyaustraliaplumbers1.example')
  expect(await domainOf('Sydney plumbers 2')).toBe('')
  expect(await domainOf('Citywide plumbers')).toBe('citywideplumbers.example')
  const matches = await call(client, 'read_rows', { sheet_id: businesses, view: 'Matches' })
  expect(sorted(matches.rows.map((r: any) => r.data.Name))).toEqual(matchNames)
  // Matches is the sheet's view, so the app shows only those.
  await expect.poll(async () => sorted(await column(api, businesses, 'Name')), { timeout: 15_000 }).toEqual(matchNames)

  await find(est.high_usd)
  expect(await col(businesses, 'Name')).toHaveLength(9)

  // The estimate first; then started with no ceiling, as an agent may: each step's limit is set when it starts.
  // Facebook page's rule reads the link Contacts fills, so it's priced at most: its 2 rows with a link before
  // Contacts runs plus the rows Contacts runs on.
  const steps = { sheet_id: businesses, columns: ['Contacts', 'Facebook page', 'Google reviews'], mode: 'empty' }
  const priced = await call(client, 'run_columns', steps)
  const facebook = priced.estimate.columns.find((c: any) => c.column === 'Facebook page')
  const contacts = priced.estimate.columns.find((c: any) => c.column === 'Contacts')
  expect(facebook).toMatchObject({ rows: 2 + contacts.rows, at_most: true })
  const run = (await call(client, 'run_columns', { ...steps, estimate_only: false })).setup_run
  expect((await waitSetup(client, run.id)).status).toBe('done')
  expect(valueOf(await cellOf('Sydney plumbers 1', 'Email'))).toBe('hello@sydneyaustraliaplumbers1.example')
  expect(valueOf(await cellOf('Sydney plumbers 1', 'Facebook')))
    .toBe('https://www.facebook.com/sydneyaustraliaplumbers1example')
  // A domain Crawl4AI doesn't know: found nothing (its 404, free); no website: not run.
  expect(await cellOf('Sydney plumbers 4', 'Contacts')).toMatchObject({ status: 'no_result' })
  expect(valueOf(await cellOf('Sydney plumbers 4', 'Email'))).toBe('')
  expect(await cellOf('Sydney plumbers 3', 'Contacts')).toMatchObject({ status: 'condition_not_met' })
  // Facebook page: on the page Contacts found, and on a Website that is a Facebook page (no Contacts there).
  expect(valueOf(await cellOf('Sydney plumbers 1', 'Facebook followers'))).toBe('2400')
  expect(await cellOf('Sydney plumbers 2', 'Contacts')).toMatchObject({ status: 'condition_not_met' })
  expect(valueOf(await cellOf('Sydney plumbers 2', 'Facebook link'))).toBe('https://www.facebook.com/'
    + 'sydneyaustraliaplumbers2')
  expect(valueOf(await cellOf('Sydney plumbers 2', 'Facebook followers'))).toBe('2400')
  expect(await cellOf('Sydney plumbers 3', 'Facebook page')).toMatchObject({ status: 'condition_not_met' })
  await expect.poll(async () => (await col(reviews, 'Review')).length, { timeout: 15_000 }).toBe(27)
  expect(new Set(await col(reviews, 'Business'))).toEqual(new Set([...names, 'Citywide plumbers']))

  // An area added as a row, with only its Area: searched next time, its Search and country filled in.
  await call(client, 'append_rows', { sheet_id: searches, rows: [{ Area: 'Manly' }] })
  const more = await estimate()
  expect([more.searches, more.high_usd]).toEqual([3, 0.00069])
  await find(more.high_usd)
  await expect.poll(async () => (await col(businesses, 'Name')).length, { timeout: 15_000 }).toBe(13)
  expect((await rowsOf(searches)).map((d: any) => [d.Search, d.Area])).toEqual([['plumbers', 'Sydney, Australia'],
    ['plumbers', 'Bondi, Australia'], ['plumbers', 'Manly, Australia']])
  expect(valueOf(await cellOf('Manly plumbers 1', 'Search'))).toBe('plumbers')
  expect((await api.delete(`/api/tables/${made.table_id}`)).ok()).toBe(true)
})

test('local businesses over REST: create, read, the estimate; a country it doesn\'t know is refused', async () => {
  const api = await authedApi()
  await setTregKey(api, MOCK_TEAM_KEY)
  const token = await makeAccessToken(api, ['read', 'write', 'run'], 'local-rest')
  const headers = { Authorization: `Bearer ${token}` }
  const bad = await api.post('/api/v1/local-businesses', { headers,
    data: { business: 'cafes', areas: ['Leeds'], country: 'ZZ' } })
  expect(bad.status()).toBe(400)
  expect((await bad.json()).error).toMatch(/country "ZZ" isn't a country's two letters/)
  const made = await api.post('/api/v1/local-businesses', { headers,
    data: { business: 'cafes', areas: ['Leeds'], country: 'GB', steps: [] } })
  expect(made.status()).toBe(201)
  const t = await made.json()
  expect([t.table_name, t.steps, t.reviews_sheet_id]).toEqual(['Local: cafes in Leeds', [], null])
  expect((await (await api.get(`/api/v1/local-businesses/${t.searches_sheet_id}`, { headers })).json()).id).toBe(t.id)
  const est = await (await api.post(`/api/v1/local-businesses/${t.id}/find-businesses`, { headers, data: {} })).json()
  expect([est.estimate_only, est.searches, est.high_usd]).toEqual([true, 1, 0.00023])
  expect((await api.delete(`/api/tables/${t.table_id}`)).ok()).toBe(true)
})
