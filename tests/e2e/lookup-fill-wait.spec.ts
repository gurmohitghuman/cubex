import { test, expect } from '@playwright/test'
import Database from 'better-sqlite3'
import { assertTestDb, authedApi, getSheet, makeAccessToken, BASE } from './helpers'
import { seedLookupSheets } from './helpers-lookup'

// A lookup that reads a formula column of the other sheet while that column
// is still filling: it's accepted, waits for the fill (REST's answer, the
// sheet payload and the column's header say so), and fills by itself once
// the formula is done. Nobody clicks "Look up every row again".

// Blank rows under Companies (added 1,000 at a time, the most one request adds), each taking the
// formula 4 to 5 ms (a tenth of its 50 ms per-row limit, so a loaded machine doesn't fail the fill) while
// its Firm is empty, so its fill (at least 48 s) outlasts REST's 10 s answer and the page's check by far.
// Once both are checked, finishSoon() gives the rows left a Firm, and the fill ends in a moment.
const SLOW_BATCHES = 12
const FORMULA = '(() => { const t = Date.now() + ({{Firm}} ? 0 : 5); while (Date.now() < t) {} '
  + 'return {{Industry}} ? {{Industry}} + "!" : "" })()'
const NOTE = 'Waits for "Sector" in "Companies" to finish filling.'

// Written in the test database: the app refuses edits to a sheet while a column of it fills. The fill holds the
// write lock most of the time, so this asks again and again rather than wait SQLite's own, longer and longer, pauses.
async function finishSoon(sheetId: string) {
  const db = new Database(assertTestDb(process.env.DB_PATH), { timeout: 0 })
  try {
    const fill = db.prepare(`UPDATE rows SET data = json_set(data, '$.Firm', 'none')
      WHERE sheet_id = ? AND COALESCE(json_extract(data, '$.Firm'), '') = ''`)
    for (const until = Date.now() + 30_000; ; await new Promise(r => setTimeout(r, 1))) {
      try { fill.run(sheetId); return } catch (err) {
        if ((err as { code?: string }).code !== 'SQLITE_BUSY' || Date.now() > until) throw err
      }
    }
  } finally { db.close() }
}

// A test that failed before its finishSoon() leaves no slow fill behind to hold up the specs after it.
let slowSheet = ''
test.afterEach(async () => { if (slowSheet) await finishSoon(slowSheet) })

test('a lookup reading a formula column that is still filling waits for it, then fills', async ({ page, context,
  playwright }) => {
  test.setTimeout(240_000)
  const api = await authedApi()
  const s = await seedLookupSheets(api)
  slowSheet = s.companiesId
  // Minted in the database before the formula's slices hold its write lock.
  const token = await makeAccessToken(api, ['read', 'write'], 'e2e lookup wait')
  for (let i = 0; i < SLOW_BATCHES; i++) {
    expect((await api.post(`/api/sheets/${s.companiesId}/rows`, { data: { count: 1_000 } })).ok()).toBeTruthy()
  }
  // Its answer comes after 3 s, as the fill isn't done; the fill starts at once.
  const formula = api.post(`/api/sheets/${s.companiesId}/formula-columns`,
    { data: { column: 'Sector', formula: FORMULA } })
  await expect.poll(async () => (await getSheet(api, s.companiesId)).data.columns).toContain('Sector')

  // REST (as MCP lookup_column): accepted while Sector fills; its answer (after 10 s, as the fill isn't done) says
  // what the fill waits for.
  const v1 = await playwright.request.newContext({
    baseURL: BASE, extraHTTPHeaders: { Authorization: `Bearer ${token}` },
  })
  const starting = v1.post(`/api/v1/sheets/${s.leadsId}/lookup-columns`, { data: {
    column: 'Sector', source_column: 'Domain', other_sheet_id: s.companiesId, match_column: 'Website',
    returns: 'value', return_column: 'Sector',
  } })

  // The app, meanwhile: the sheet's lookup carries the note, and the column's header shows it.
  await expect.poll(async () => (await getSheet(api, s.leadsId)).data.lookupColumns?.Sector)
    .toMatchObject({ status: 'filling', waiting: NOTE })
  await context.addCookies((await api.storageState()).cookies)
  await page.goto(`${BASE}/table/${s.leadsTable}`)
  await expect(page.locator('.ag-row[row-index="0"]').first()).toBeVisible({ timeout: 15_000 })
  await page.getByTestId('lookup-icon').hover()
  await expect(page.getByTestId('header-tip')).toContainText(NOTE)
  const filling = await formula
  expect(filling.ok(), await filling.text()).toBeTruthy()
  expect((await filling.json()).status).toBe('filling')
  const started = await starting
  expect(started.status(), await started.text()).toBe(201)
  expect(await started.json()).toMatchObject({ column: 'Sector', status: 'filling', waiting: NOTE })
  // Still waiting now, so the fill below is one that waited.
  expect((await getSheet(api, s.leadsId)).data.lookupColumns.Sector).toMatchObject({ status: 'filling', waiting: NOTE })

  // Once the formula is done, the lookup fills by itself, with the formula's values.
  await finishSoon(s.companiesId)
  await expect.poll(async () => (await getSheet(api, s.leadsId)).data.lookupColumns.Sector.status,
    { timeout: 120_000, intervals: [250] }).toBe('done')
  const sheet = await getSheet(api, s.leadsId)
  expect(sheet.data.rows.map((r: any) => r.data.Sector ?? '')).toEqual(['Robots!', 'Energy!', ''])
  expect(sheet.data.lookupColumns.Sector).toMatchObject({ status: 'done', filledRows: 2, error: null })
  await expect(page.locator('.ag-center-cols-container .ag-row[row-index="0"]')).toContainText('Robots!',
    { timeout: 15_000 })
  await v1.dispose()
})
