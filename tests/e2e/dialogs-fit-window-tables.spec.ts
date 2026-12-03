// Every dialog stays inside the window (components/Modal.tsx): the hiring, AI visibility, social, local and
// auto-run dialogs, opened as a person opens them (treg is the harness's mock), at a short window and at a laptop's
// usual page height: the box inside the window, its main button in view without scrolling (helpers-dialogs-fit.ts).
// The sheet's dialogs are in dialogs-fit-window.spec.ts.
import { test, expect, type Page, type APIRequestContext } from '@playwright/test'
import { authedApi, BASE, getSheet } from './helpers'
import { freshTreg, startRun, verifiedEmailRun, waitRun, seedCsv } from './helpers-enrich'
import { seedViaWebhook } from './helpers-autorun'
import { companiesCsv, waitAdded } from './helpers-list'
import { openColumnType } from './helpers-ui'
import { expectFits, loaded, login, header, clearTables, until } from './helpers-dialogs-fit'

test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: 1440, height: 900 }) })

test('Turn on auto-run', async ({ page, context }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 2200, height: 900 })
  const api = await authedApi()
  await freshTreg(api)
  const { tableId, sheetId } = await seedViaWebhook(api, [{ Name: 'Maya Chen', Website: 'stripe.com' }])
  await waitRun(api, await startRun(api, sheetId, verifiedEmailRun()), ['completed'])
  await login(api, context)
  await page.goto(`${BASE}/table/${tableId}`)
  await loaded(page)
  await header(page, 'Work email').locator('.ag-header-cell-text').first().click()
  await page.getByRole('menuitem', { name: '⚡ Turn On Auto-run' }).click()
  const dialog = page.getByTestId('autorun-dialog')
  await expect(dialog).toBeVisible()
  await expect(page.getByTestId('autorun-webhook')).toBeVisible()
  await expectFits(page, 'autorun', dialog, dialog.getByRole('button', { name: 'Turn on' }))
})

test('Find buyers', async ({ page, context }) => {
  test.setTimeout(150_000)
  const api = await authedApi()
  await freshTreg(api)
  const made = await api.post('/api/hiring', { data: { roles: ['Account Executive'], country: 'US' } })
  expect(made.ok(), await made.text()).toBeTruthy()
  const h = (await made.json()).hiring
  const est = (await (await api.post(`/api/hiring/${h.id}/check`, { data: { estimateOnly: true } })).json()).estimate
  const started = await (await api.post(`/api/hiring/${h.id}/check`,
    { data: { timeZone: 'UTC', maxCostUsd: est.highUsd } })).json()
  await waitRun(api, started.check.runId, ['completed'])
  await waitAdded(h.searchesSheetId)
  await until(async () => (await (await api.get(`/api/hiring/${h.id}`)).json()).hiring.checks[0].stage,
    s => s === 'done', 'check')
  await login(api, context)
  await page.goto(`${BASE}/table/${h.tableId}/${h.companiesSheetId}`)
  const open = page.getByTestId('hiring-banner').getByTestId('hiring-find-buyers')
  await expect(open).toBeEnabled({ timeout: 15_000 })
  await open.click()
  const dialog = page.getByTestId('hiring-buyers')
  await expect(dialog.getByTestId('column-run-estimate')).toContainText('Buyer search')
  await expectFits(page, 'find-buyers', dialog, [dialog.getByTestId('hiring-buyers-go'),
    dialog.getByTestId('hiring-buyers-cost')])
})

test('AI visibility', async ({ page, context }) => {
  test.setTimeout(120_000)
  const api = await authedApi()
  await freshTreg(api)
  await clearTables(api)
  await login(api, context)
  await page.goto(`${BASE}/`)
  await page.getByTestId('ai-visibility-open').click()
  const dialog = page.getByTestId('ai-visibility-dialog')
  await dialog.getByLabel('Your brand').fill('Acme CRM')
  await dialog.getByLabel('Other brands to look for').fill('Northdesk, Pipewell')
  await dialog.getByLabel('Your site').fill('acme-crm.com')
  await dialog.getByLabel('Questions').fill('Best CRM for a small team?\nCheapest CRM for two people?')
  await expect(dialog).toContainText('2 questions, 4 engines')
  await expectFits(page, 'ai-visibility', dialog, dialog.getByTestId('ai-visibility-create'))
})

test('Hiring (More options open)', async ({ page, context }) => {
  test.setTimeout(90_000)
  const api = await authedApi()
  await freshTreg(api)
  await clearTables(api)
  await login(api, context)
  await page.goto(`${BASE}/`)
  await page.getByTestId('hiring-open').click()
  const dialog = page.getByTestId('hiring-dialog')
  await dialog.getByLabel('Role titles').fill('SDR')
  await dialog.getByRole('button', { name: 'More options' }).click()
  await dialog.getByLabel('Only roles whose description mentions any of these words').fill('outbound, Salesforce')
  await dialog.getByLabel('Leave out roles whose title has').fill('intern')
  await dialog.getByRole('group', { name: 'Seniority' }).getByLabel('Senior', { exact: true }).check()
  await dialog.getByLabel('Companies with at least N matching roles').fill('2')
  await dialog.getByLabel('Leave these companies out of Companies').fill('https://www.bluefin-data.io')
  await expectFits(page, 'hiring', dialog, dialog.getByTestId('hiring-create'))
})

test('Hiring filters', async ({ page, context }) => {
  test.setTimeout(90_000)
  const api = await authedApi()
  await freshTreg(api)
  const made = await api.post('/api/hiring', { data: { roles: ['SDR'], country: 'US', minRoles: 3 } })
  expect(made.ok(), await made.text()).toBeTruthy()
  const h = (await made.json()).hiring
  await login(api, context)
  await page.goto(`${BASE}/table/${h.tableId}/${h.companiesSheetId}`)
  await page.getByTestId('hiring-banner').getByTestId('hiring-filters').click()
  const dialog = page.getByTestId('hiring-filters-dialog')
  await expect(dialog).toBeVisible()
  await expectFits(page, 'hiring-filters', dialog, dialog.getByTestId('hiring-filters-save'))
})

test('Open roles', async ({ page, context }) => {
  test.setTimeout(120_000)
  const api = await authedApi()
  await freshTreg(api)
  const { tableId } = await seedCsv(api, companiesCsv([
    ['Northwind', 'https://www.northwind-labs.io/'], ['Bluefin', 'bluefin-data.io'],
  ]))
  await login(api, context)
  await page.goto(`${BASE}/table/${tableId}`)
  await loaded(page)
  await openColumnType(page, 'Enrichment')
  await page.getByTestId('enrich-drawer').getByTestId('open-roles-popular').click()
  const dialog = page.getByTestId('open-roles-dialog')
  await dialog.getByLabel('Role titles').fill('SDR')
  await dialog.getByTestId('open-roles-cost-step').click()
  await expect(page.getByTestId('open-roles-cost')).toContainText('never more')
  await expectFits(page, 'open-roles', dialog, dialog.getByTestId('open-roles-go'))
})

async function openSocial(page: Page, api: APIRequestContext, context: { addCookies: (c: any) => Promise<void> }) {
  await freshTreg(api)
  await clearTables(api)
  await login(api, context)
  await page.goto(`${BASE}/`)
  await page.getByTestId('social-open').click()
  const dialog = page.getByTestId('social-dialog')
  await expect(dialog.getByRole('checkbox', { name: 'TikTok' })).toBeVisible({ timeout: 15_000 })
  await dialog.getByLabel('Topic').fill('morning routine')
  await dialog.getByRole('checkbox', { name: 'TikTok' }).check()
  await dialog.getByRole('checkbox', { name: 'Transcript' }).check()
  await dialog.getByRole('checkbox', { name: 'Creator\'s usual views' }).check()
  return dialog
}

test('Social research', async ({ page, context }) => {
  test.setTimeout(120_000)
  const dialog = await openSocial(page, await authedApi(), context)
  await expectFits(page, 'social', dialog, dialog.getByTestId('social-create'))
})

test('Social find-posts confirm', async ({ page, context }) => {
  test.setTimeout(120_000)
  const dialog = await openSocial(page, await authedApi(), context)
  await dialog.getByTestId('social-create').click()
  const confirm = page.getByTestId('social-find-confirm')
  await expect(confirm).toContainText('Searches 1 search on TikTok', { timeout: 30_000 })
  await expectFits(page, 'social-find-confirm', confirm, confirm.getByTestId('social-find-go'))
})

async function openLocal(page: Page, api: APIRequestContext, context: { addCookies: (c: any) => Promise<void> }) {
  await freshTreg(api)
  await clearTables(api)
  await login(api, context)
  await page.goto(`${BASE}/`)
  await page.getByTestId('local-open').click()
  const dialog = page.getByTestId('local-dialog')
  await expect(dialog).toContainText(/Maps rank · \$[\d.]+ a business/, { timeout: 15_000 })
  await dialog.getByLabel('What kind of business').fill('plumbers')
  await dialog.getByLabel('Where').fill('Sydney')
  for (const s of ['Facebook page', 'Google reviews', 'Maps rank']) {
    await dialog.getByRole('checkbox', { name: s }).check()
  }
  await expect(dialog.getByTestId('local-cost')).toContainText('costs at most')
  return dialog
}

test('Find local businesses', async ({ page, context }) => {
  test.setTimeout(120_000)
  const dialog = await openLocal(page, await authedApi(), context)
  await expectFits(page, 'local', dialog, [dialog.getByTestId('local-create'), dialog.getByTestId('local-cost')])
})

test('Find local businesses: every business in each city', async ({ page, context }) => {
  test.setTimeout(120_000)
  const api = await authedApi()
  const dialog = await openLocal(page, api, context)
  await dialog.getByRole('radio', { name: /Every business in each city/ }).click()
  await dialog.getByLabel('What kind of business').fill('coffee')
  await dialog.getByLabel('Where').fill('Austin, TX\nDallas, TX')
  await expect(dialog.getByTestId('local-category')).toContainText('Pick one:')
  await dialog.getByTestId('local-category').getByRole('button', { name: 'Coffee shop' }).click()
  await expect(dialog.getByTestId('local-cost')).toContainText('Every business in 2 cities')
  await expectFits(page, 'local-cities', dialog, [dialog.getByTestId('local-create'), dialog.getByTestId('local-cost')])
})

test('Find businesses confirm', async ({ page, context }) => {
  test.setTimeout(120_000)
  const api = await authedApi()
  const dialog = await openLocal(page, api, context)
  await dialog.getByTestId('local-create').click()
  // The press started the first search; Find businesses prices the next one once it has added its businesses.
  const banner = page.getByTestId('local-banner')
  await expect(banner).toBeVisible({ timeout: 30_000 })
  const sheetId = new URL(page.url()).pathname.split('/').pop()!
  await until(async () => (await getSheet(api, sheetId)).data.rows.length, n => n === 5, 'businesses found')
  await banner.getByTestId('local-find').click()
  const confirm = page.getByTestId('local-find-confirm')
  await expect(confirm).toContainText('Searches Google Maps for 1 area', { timeout: 30_000 })
  await expectFits(page, 'local-find-confirm', confirm, confirm.getByTestId('local-find-go'))
  await clearTables(api)
})
