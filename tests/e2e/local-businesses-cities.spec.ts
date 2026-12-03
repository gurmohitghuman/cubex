import { test, expect } from '@playwright/test'
import { authedApi, makeAccessToken, BASE } from './helpers'
import { mcpClient, call, callError } from './helpers-mcp'
import { column, waitSetup } from './helpers-setups'
import { freshTreg } from './helpers-enrich'
import { mockTreg } from './helpers-treg'
import { Receiver } from './helpers-receiver'
import { leadsCsv } from '../mock-treg/leads-csv.mjs'

// Every business in each city (local_businesses with every_business), against the mock treg: the free checks
// refuse a word that isn't a Google Maps category and a city its data lacks, before anything is made. The table's
// city search is one job a city (tests/mock-treg/async-jobs.mjs), its file of every business (scope all) served
// here, one file a city: the businesses with an email and without one are added, a business both cities find
// once (by its Maps link). Find businesses searches only the cities not searched yet: none left is refused; a city
// added as a row ("Dallas, TX" in City) is split, given the table's category, and searched next. Contacts finds
// socials and leaves Email (the city search's) alone; Google reviews reads the Maps link. In the app, the dialog
// checks the category as it is typed (a word that isn't one offers some to pick), wants each city's state, prices
// the most a city, and one press makes the table and starts the search; Find businesses then has no city left.
const FILES = '/maps/{city}.csv'
const csv = (body: string) => ({ status: 200, headers: { 'Content-Type': 'text/csv' }, body })
const sorted = (v: unknown[]) => v.map(String).sort()
const valueOf = (c: any) => (c && typeof c === 'object' ? c.value : c) ?? ''
const AUSTIN = leadsCsv(3, 'Plumber', { city: 'Austin', state: 'Texas', short: 'TX', noEmail: 2, shared: true })

let receiver: Receiver
test.beforeAll(async () => { receiver = new Receiver(); await receiver.start() })
test.afterAll(async () => { await receiver.stop() })

test('local_businesses: every business in each city, a city added, the steps', async () => {
  test.setTimeout(180_000)
  const api = await authedApi()
  await freshTreg(api, { asyncPolls: 1, asyncEmails: 4, asyncFileBase: receiver.url('', 'files'),
    asyncFilePath: FILES })
  receiver.on('/maps/austin.csv', csv(AUSTIN))
  receiver.on('/maps/dallas.csv', csv(leadsCsv(2, 'Plumber', { city: 'Dallas', state: 'Texas', short: 'TX',
    noEmail: 1, shared: true })))
  const client = await mcpClient(await makeAccessToken(api, ['read', 'write', 'run'], 'local-cities'))
  const create = (b: Record<string, unknown>) => ({ action: 'create', every_business: true, country: 'US', ...b })

  expect(await callError(client, 'local_businesses', create({ business: 'coffee', areas: ['Austin, TX'] })))
    .toMatch(/"coffee" isn't a Google Maps category.*Coffee shop, Coffee roastery/)
  expect(await callError(client, 'local_businesses', create({ business: 'plumbers', areas: ['Austn, TX'] })))
    .toMatch(/Google Maps' data has no "Austn, Texas"/)
  expect(await callError(client, 'local_businesses', create({ business: 'plumbers', areas: ['Austin'] })))
    .toMatch(/"Austin" needs its state: Austin, TX/)

  const made = await call(client, 'local_businesses', create({ business: 'plumbers', areas: ['Austin, TX'],
    steps: ['contacts', 'reviews'], most_per_city: 6 }))
  expect([made.mode, made.category, made.most_per_city, made.areas]).toEqual(['cities', 'Plumber', 6,
    ['Austin, Texas']])
  const searches = made.searches_sheet_id, businesses = made.businesses_sheet_id, reviews = made.reviews_sheet_id
  const rowsOf = async (sheet: string) =>
    (await call(client, 'read_rows', { sheet_id: sheet, include_status: true })).rows.map((r: any) => r.data)
  const col = async (sheet: string, name: string) => (await rowsOf(sheet)).map((d: any) => valueOf(d[name]))
  const cellOf = async (name: string, column: string) =>
    valueOf((await rowsOf(businesses)).find((d: any) => d.Name === name)?.[column])

  const estimate = () => call(client, 'local_businesses', { action: 'find_businesses', id: made.id })
  const est = await estimate()
  expect([est.mode, est.searches, est.low_usd, est.high_usd, est.emails_up_to, est.most_per_city,
    est.unknown_cities]).toEqual(['cities', 1, 0, 0.0114, 6, 6, []])
  const find = async (most: number) => {
    const found = await call(client, 'local_businesses', { action: 'find_businesses', id: made.id,
      estimate_only: false, max_cost_usd: most })
    await expect.poll(async () => (await call(client, 'get_run', { action: 'status', run_type: 'enrichment',
      run_id: found.run_id })).status, { timeout: 60_000 }).toBe('completed')
    return found.day as string
  }
  const today = await find(est.high_usd)
  const austin = [1, 2, 3, 4, 5].map(n => `Austin Plumbing ${n}`)
  await expect.poll(async () => sorted(await col(businesses, 'Name')), { timeout: 20_000 })
    .toEqual(sorted([...austin, 'Statewide Plumbing']))
  expect(await cellOf('Austin Plumbing 1', 'Email')).toBe('office@austinplumber1.example')
  expect(await cellOf('Austin Plumbing 4', 'Email')).toBe('')
  expect(await cellOf('Austin Plumbing 1', 'Maps link')).toBe('https://maps.example/place/austin-1')
  // City and State as the provider's file has them.
  expect([await cellOf('Austin Plumbing 2', 'City'), await cellOf('Austin Plumbing 2', 'State')])
    .toEqual(['Austin, TX', 'Texas'])
  expect(await col(businesses, 'Search')).toEqual(Array(6).fill('Plumber'))
  expect(await col(businesses, 'First seen')).toEqual(Array(6).fill(today))
  await expect.poll(() => cellOf('Austin Plumbing 1', 'Domain'), { timeout: 15_000 }).toBe('austinplumber1.example')
  expect(String(await col(searches, 'Businesses found'))).toMatch(/6 rows added/)

  // One job, its fixed inputs; the file of every business, asked for once.
  const sent = await mockTreg.requests()
  const starts = sent.filter(r => r.path === '/call/mapsdata.web.scrape.job.start')
  expect(starts).toHaveLength(1)
  expect(JSON.parse(starts[0].body)).toEqual({ query: 'Plumber', cities: [{ city: 'Austin', state: 'Texas' }],
    country: 'us', total_limit: 6, limit_basis: 'emails', max_emails_per_company: 1, include_variants: false })
  const results = sent.filter(r => r.path === '/call/mapsdata.web.scrape.job.results')
  expect(results.map(r => new URLSearchParams(r.query).get('scope'))).toEqual(['all'])
  expect(receiver.hitsOn('/maps/austin.csv')).toHaveLength(1)

  expect(await callError(client, 'local_businesses', { action: 'find_businesses', id: made.id,
    estimate_only: false, max_cost_usd: 1 })).toMatch(/^Every city on Searches was searched already/)

  // A city added as a row: split, the table's category, searched next; the business both cities find, once.
  await call(client, 'append_rows', { sheet_id: searches, rows: [{ City: 'Dallas, TX' }] })
  const more = await estimate()
  expect([more.searches, more.high_usd]).toEqual([1, 0.0114])
  await find(more.high_usd)
  await expect.poll(async () => (await col(businesses, 'Name')).length, { timeout: 20_000 }).toBe(9)
  expect((await col(businesses, 'Name')).filter((n: string) => n === 'Statewide Plumbing')).toHaveLength(1)
  expect((await rowsOf(searches)).map((d: any) => [d.Search, d.City, d.State])).toEqual([
    ['Plumber', 'Austin', 'Texas'], ['Plumber', 'Dallas', 'Texas']])

  // The steps: socials from the website, Email left as the city search found it; reviews on the Maps link.
  const steps = { sheet_id: businesses, columns: ['Contacts', 'Google reviews'], mode: 'empty' }
  await call(client, 'run_columns', steps)
  const run = (await call(client, 'run_columns', { ...steps, estimate_only: false })).setup_run
  expect((await waitSetup(client, run.id)).status).toBe('done')
  expect(await cellOf('Austin Plumbing 4', 'Facebook')).toBe('https://www.facebook.com/austinplumber4example')
  expect(await cellOf('Austin Plumbing 4', 'Email')).toBe('')
  expect(await cellOf('Austin Plumbing 1', 'Email')).toBe('office@austinplumber1.example')
  await expect.poll(async () => (await col(reviews, 'Review')).length, { timeout: 20_000 }).toBe(27)
  expect(new Set(await col(reviews, 'Maps link'))).toEqual(new Set(await col(businesses, 'Maps link')))
  expect((await api.delete(`/api/tables/${made.table_id}`)).ok()).toBe(true)
  await api.dispose()
})

test('every business in each city over REST, and the app\'s free category check', async () => {
  const api = await authedApi()
  await freshTreg(api)
  const token = await makeAccessToken(api, ['read', 'write', 'run'], 'local-cities-rest')
  const headers = { Authorization: `Bearer ${token}` }
  const outside = await api.post('/api/v1/local-businesses', { headers,
    data: { business: 'cafes', areas: ['Paris, IDF'], country: 'FR', every_business: true } })
  expect(outside.status()).toBe(400)
  expect((await outside.json()).error).toMatch(/^Every business in each city covers United/)
  const made = await api.post('/api/v1/local-businesses', { headers, data: { business: 'dentists',
    areas: ['Toronto, ON'], country: 'CA', every_business: true, most_per_city: 100, steps: [] } })
  expect(made.status()).toBe(201)
  const t = await made.json()
  expect([t.mode, t.category, t.areas, t.most_per_city]).toEqual(['cities', 'Dentist', ['Toronto, Ontario'], 100])
  const est = await (await api.post(`/api/v1/local-businesses/${t.id}/find-businesses`, { headers, data: {} })).json()
  expect([est.mode, est.searches, est.high_usd, est.emails_up_to]).toEqual(['cities', 1, 0.19, 100])
  expect((await api.delete(`/api/tables/${t.table_id}`)).ok()).toBe(true)

  const check = async (words: string, country: string) =>
    (await api.get(`/api/local-businesses/category?words=${encodeURIComponent(words)}&country=${country}`)).json()
  expect(await check('plumbers', 'US')).toEqual({ checked: true, category: 'Plumber', suggestions: [],
    rare: false, alternatives: [] })
  expect(await check('hair salon', 'GB')).toMatchObject({ category: 'Hair salon', rare: true,
    alternatives: ['Hairdresser'] })
  expect((await check('coffee', 'US')).suggestions).toEqual(['Coffee shop', 'Coffee roastery'])
  expect((await check('plumbers, dentists', 'US')).category).toBe('Plumber, Dentist')
  await api.dispose()
})

test('the app: every business in each city, from the dialog to its businesses', async ({ page, context }) => {
  test.setTimeout(120_000)
  const api = await authedApi()
  await freshTreg(api, { asyncPolls: 1, asyncEmails: 4, asyncFileBase: receiver.url('', 'files'),
    asyncFilePath: FILES })
  receiver.on('/maps/austin.csv', csv(AUSTIN))
  // The dashboard offers Find local businesses while it has no tables (an earlier spec may leave one).
  for (const t of await (await api.get('/api/tables')).json()) await api.delete(`/api/tables/${t.id}`)
  await context.addCookies((await api.storageState()).cookies)
  await page.goto(`${BASE}/`)
  await page.getByTestId('local-open').click()
  const dialog = page.getByTestId('local-dialog')
  await expect(dialog.getByTestId('local-cost')).toHaveText('Say what kind of business.', { timeout: 15_000 })
  await dialog.getByRole('radio', { name: /Every business in each city/ }).click()
  await expect(dialog.getByLabel('Country').locator('option')).toHaveCount(4)
  await dialog.getByLabel('Country').selectOption('US')
  await expect(dialog.getByRole('checkbox', { name: /Maps rank/ })).toHaveCount(0)
  await expect(dialog.getByRole('checkbox', { name: /Socials from the website/ })).toBeChecked()

  const kind = dialog.getByLabel('What kind of business')
  const line = dialog.getByTestId('local-category')
  const cost = dialog.getByTestId('local-cost')
  await kind.fill('coffee')
  await expect(line).toContainText('Not a Google Maps category. Pick one:')
  await dialog.getByLabel('Where').fill('Austin, TX')
  await expect(cost).toHaveText('Pick the Google Maps category to search for.')
  await line.getByRole('button', { name: 'Coffee shop' }).click()
  await expect(line.getByRole('button', { name: 'Coffee shop' })).toHaveAttribute('aria-pressed', 'true')
  await kind.fill('plumbers')
  await expect(line).toContainText('Google Maps category: Plumber')
  await dialog.getByLabel('Where').fill('Austin')
  await expect(cost).toHaveText('Each city needs its state after a comma: Austin, TX.')
  await dialog.getByLabel('Where').fill('Austin, TX')
  await dialog.getByLabel('Most businesses with an email, each city').selectOption('100')
  await expect(cost).toHaveText('Every business in 1 city: $0.0019 for each one with an email, up to 100 a city, '
    + 'the rest free. At most $0.19 is held from your treg balance and what isn\'t used comes back. Results come a '
    + 'few minutes later; research runs later, its cost shown first.')
  await dialog.getByTestId('local-create').click()

  const banner = page.getByTestId('local-banner')
  await expect(banner).toContainText('Every Plumber in each city', { timeout: 30_000 })
  await expect(page).toHaveURL(/\/table\/[^/]+\/[^/]+$/)
  const [tableId, sheetId] = new URL(page.url()).pathname.split('/').slice(-2)
  await expect.poll(async () => (await column(api, sheetId, 'Name')).length, { timeout: 60_000 }).toBe(6)
  expect((await column(api, sheetId, 'Email')).filter(Boolean)).toHaveLength(4)
  await banner.getByTestId('local-find').click()
  const confirm = page.getByTestId('local-find-confirm')
  await expect(confirm.getByTestId('local-find-done')).toContainText('Every city on Searches was searched already.')
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  expect((await api.delete(`/api/tables/${tableId}`)).ok()).toBe(true)
  await api.dispose()
})
