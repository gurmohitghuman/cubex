import { test, expect, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test'
import { authedApi, BASE, seedSheet } from './helpers'
import { readDb } from './helpers-enrich'

// The HTTP API dialog's AI helpers (Auto-fill, Ask AI to fix this) change the request and nothing else: "Only run if",
// retries, how many at once, Leave out empty values, and what the dialog has no field for (the timeout, the deleted
// columns the request read) stay. They used to replace the whole form, so a run after one took every row. On a
// column's Edit, with the AI's answer and the preview stubbed: what is saved after is what counts.

const RULE = '{{val}} is not empty'
const SETTINGS = { previewSize: 3, batchSize: 7, retries: 0, runIf: RULE }
const REQUEST = { timeout: 4000, skipEmpty: true, goneColumns: ['Old'] }
// As the server answers (lib/http-config-shape.ts toModalConfig): the request, and defaults for the settings.
const answer = (endpointUrl: string) => ({
  method: 'POST', endpointUrl, queryParams: [], headers: [{ key: 'X-New', value: 'b' }], body: '{"v": "{{val}}"}',
  responseMapping: [{ jsonPath: '$.y', columnName: 'X' }],
  previewSize: 5, concurrency: 5, retries: 2, retryPost: false, skipEmpty: false,
})
const newest = (sheetId: string) => JSON.parse(readDb(db => db.prepare(
  'SELECT config FROM http_runs WHERE sheet_id = ? ORDER BY rowid DESC LIMIT 1').pluck().get(sheetId)))

async function openEdit(api: APIRequestContext, page: Page, context: BrowserContext): Promise<string> {
  const { tableId, sheetId } = await seedSheet(api, 3)
  const made = await api.post('/api/http/run', { data: { sheetId, masterColumnName: 'Lookup', saveOnly: true, config: {
    ...SETTINGS,
    requestConfig: { ...REQUEST, method: 'GET', url: 'https://api.example.test/one?q={{val}}',
      headers: { 'X-Kind': 'a' } },
    responseMapping: [{ jsonPath: '$.x', columnName: 'X' }] } } })
  expect(made.status(), await made.text()).toBe(200)
  expect(newest(sheetId)).toMatchObject({ ...SETTINGS, requestConfig: REQUEST })
  await context.addCookies((await api.storageState()).cookies)
  await page.goto(`${BASE}/table/${tableId}`)
  const header = page.locator('.ag-header-cell').filter({ hasText: 'Lookup' }).first()
  await expect(header).toBeVisible({ timeout: 15_000 })
  await header.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /Edit HTTP API Column/ }).click()
  await expect(page.getByPlaceholder('https://api.example.com/data'))
    .toHaveValue(/example\.test\/one/, { timeout: 10_000 })
  return sheetId
}

async function save(page: Page) {
  await page.getByTestId('http-save-setup').click()
  await expect(page.getByText('Setup saved. Nothing ran.')).toBeVisible()
}

test('Ask AI to fix this changes the request; the rule and the other settings stay', async ({ page, context }) => {
  test.setTimeout(60_000)
  const sheetId = await openEdit(await authedApi(), page, context)
  const previews: any[] = []
  await page.route('**/api/http/preview', async route => {
    previews.push(route.request().postDataJSON().config)
    await route.fulfill({ json: { previewResults: [
      { rowIndex: 0, status: 'error', error: 'HTTP 404: no such route', extractedFields: {} }] } })
  })
  await page.route('**/api/http/troubleshoot-config', route => route.fulfill({
    json: { config: answer('https://api.example.test/fixed'), explanation: 'Fixed the address.' } }))
  await page.getByRole('button', { name: /^Try on/ }).click()
  await page.getByRole('button', { name: 'Ask AI to fix this' }).click()
  await page.getByRole('button', { name: 'Apply fix and try again' }).click()

  // The preview it starts at once, and what is saved after.
  await expect.poll(() => previews.length).toBe(2)
  const kept = { ...SETTINGS, requestConfig: { ...REQUEST, method: 'POST', url: 'https://api.example.test/fixed',
    headers: { 'X-New': 'b' }, body: '{"v": "{{val}}"}' } }
  expect(previews[1]).toMatchObject(kept)
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await save(page)
  expect(newest(sheetId)).toMatchObject({ ...kept, responseMapping: [{ jsonPath: '$.y', columnName: 'X' }] })
})

test('Auto-fill does too, a setting changed while it was working included', async ({ page, context }) => {
  test.setTimeout(60_000)
  const sheetId = await openEdit(await authedApi(), page, context)
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/http/generate-config', async route => {
    await held
    await route.fulfill({ json: { config: { ...answer('https://api.example.test/new'), connectionName: 'New name' } } })
  })
  await page.getByPlaceholder(/Look up each company/).fill('company size')
  await page.getByRole('button', { name: 'Auto-fill below' }).click()
  await expect(page.getByText('Filling fields…')).toBeVisible()
  const rule = page.getByTestId('run-if').locator('textarea.font-mono')
  await rule.fill('{{val}} contains "v1"')
  release()

  await expect(page.getByPlaceholder('https://api.example.com/data')).toHaveValue('https://api.example.test/new')
  await expect(rule).toHaveValue('{{val}} contains "v1"')
  await expect(page.getByPlaceholder('e.g., Email Verification, Company Lookup')).toHaveValue('Lookup')
  await save(page)
  expect(newest(sheetId)).toMatchObject({ ...SETTINGS, runIf: '{{val}} contains "v1"',
    requestConfig: { ...REQUEST, method: 'POST', url: 'https://api.example.test/new', headers: { 'X-New': 'b' } } })
})
