import { test, expect, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test'
import { authedApi, BASE, seedSheet } from './helpers'
import { readDb } from './helpers-enrich'
import { openColumnType } from './helpers-ui'

// The HTTP API dialog's AI helpers (Auto-fill, Ask AI to fix this) change the request and nothing else: "Only run if",
// retries, how many at once, Leave out empty values, and what the dialog has no field for (the timeout, the deleted
// columns the request read) stay. They used to replace the whole form, so a run after one took every row. On a
// column's Edit, with the AI's answer and the preview stubbed: what is saved after is what counts. An answer that
// comes once the form is gone belongs to no other form. A template keeps the rule too, unless it has its own.

const RULE = '{{val}} is not empty'
const SETTINGS = { previewSize: 3, batchSize: 7, retries: 0, retryPost: true, runIf: RULE }
const REQUEST = { timeout: 4000, skipEmpty: true, goneColumns: ['Old'] }
// As the server answers (lib/http-config-shape.ts toModalConfig): the request, and defaults for the settings.
const answer = (endpointUrl: string) => ({
  method: 'POST', endpointUrl, queryParams: [], headers: [{ key: 'X-New', value: 'b' }], body: '{"v": "{{val}}"}',
  responseMapping: [{ jsonPath: '$.y', columnName: 'X' }],
  previewSize: 5, concurrency: 5, retries: 2, retryPost: false, skipEmpty: false,
})
const newest = (sheetId: string) => JSON.parse(readDb(db => db.prepare(
  'SELECT config FROM http_runs WHERE sheet_id = ? ORDER BY rowid DESC LIMIT 1').pluck().get(sheetId)))

async function openEdit(api: APIRequestContext, page: Page, context: BrowserContext, more?: string): Promise<string> {
  const { tableId, sheetId } = await seedSheet(api, 3)
  if (more) await saveSetup(api, sheetId, more, 'https://api.example.test/other?q={{val}}')
  await saveSetup(api, sheetId, 'Lookup', 'https://api.example.test/one?q={{val}}')
  expect(newest(sheetId)).toMatchObject({ ...SETTINGS, requestConfig: REQUEST })
  await context.addCookies((await api.storageState()).cookies)
  await page.goto(`${BASE}/table/${tableId}`)
  await edit(page, 'Lookup', /example\.test\/one/)
  return sheetId
}

async function saveSetup(api: APIRequestContext, sheetId: string, column: string, url: string) {
  const made = await api.post('/api/http/run', { data: { sheetId, masterColumnName: column, saveOnly: true, config: {
    ...SETTINGS, requestConfig: { ...REQUEST, method: 'GET', url, headers: { 'X-Kind': 'a' } },
    responseMapping: [{ jsonPath: '$.x', columnName: column === 'Lookup' ? 'X' : `${column} X` }] } } })
  expect(made.status(), await made.text()).toBe(200)
}
const address = (page: Page) => page.getByPlaceholder('https://api.example.com/data')
async function edit(page: Page, column: string, url: RegExp) {
  const header = page.locator('.ag-header-cell').filter({ hasText: column }).first()
  await expect(header).toBeVisible({ timeout: 15_000 })
  await header.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /Edit HTTP API Column/ }).click()
  await expect(address(page)).toHaveValue(url, { timeout: 10_000 })
}
// Auto-fill clicked, its answer (a request to url) held until the returned function is called.
async function autoFill(page: Page, url: string): Promise<() => void> {
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/http/generate-config', async route => {
    await held
    await route.fulfill({ json: { config: { ...answer(url), connectionName: 'New name' } } })
  })
  await page.getByPlaceholder(/Look up each company/).fill('company size')
  await page.getByRole('button', { name: 'Auto-fill below' }).click()
  await expect(page.getByText('Filling fields…')).toBeVisible()
  return release
}
const NOT_USED = /Auto-fill finished after you had moved on/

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
  const asked: any[] = []
  await page.route('**/api/http/troubleshoot-config', route => {
    asked.push(route.request().postDataJSON())
    return route.fulfill({
      json: { config: answer('https://api.example.test/fixed'), explanation: 'Fixed the address.' } })
  })
  await page.getByRole('button', { name: /^Try on/ }).click()
  await page.getByRole('button', { name: 'Ask AI to fix this' }).click()
  await page.getByRole('button', { name: 'Apply fix and try again' }).click()

  // The preview it starts at once, and what is saved after.
  await expect.poll(() => previews.length).toBe(2)
  const kept = { ...SETTINGS, requestConfig: { ...REQUEST, method: 'POST', url: 'https://api.example.test/fixed',
    headers: { 'X-New': 'b' }, body: '{"v": "{{val}}"}' } }
  expect(previews[1]).toMatchObject(kept)
  // Asked again, it sends the requests the form held before too: they say what in it is a key (lib unit-tested).
  await page.getByRole('button', { name: 'Ask AI to fix this' }).click()
  await expect.poll(() => asked.length).toBe(2)
  const urls = asked.map(a => a.earlier.map((r: any) => r.endpointUrl))
  const [one, fixed] = ['https://api.example.test/one?q={{val}}', 'https://api.example.test/fixed']
  expect(urls).toEqual([[one], [one, fixed]])
  expect(asked[1].earlier[0].headers).toEqual([{ key: 'X-Kind', value: 'a' }])
  await page.getByRole('button', { name: 'Ignore', exact: true }).click()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await save(page)
  expect(newest(sheetId)).toMatchObject({ ...kept, responseMapping: [{ jsonPath: '$.y', columnName: 'X' }] })
})

test('every request the form held is sent along to AI fix this, until it is closed', async ({ page, context }) => {
  test.setTimeout(60_000)
  const api = await authedApi()
  const template = { data: { name: 'Held', config: answer('https://api.example.test/from-template') } }
  expect((await api.post('/api/http/templates', template)).ok()).toBeTruthy()
  await openEdit(api, page, context, 'Other')
  const asked: any[] = []
  await page.route('**/api/http/preview', route => route.fulfill({ json: { previewResults: [
    { rowIndex: 0, status: 'error', error: 'HTTP 404: no such route', extractedFields: {} }] } }))
  await page.route('**/api/http/troubleshoot-config', route => {
    asked.push(route.request().postDataJSON())
    return route.fulfill({ status: 502, json: { error: 'No answer.' } })
  })
  const ask = async () => {
    const before = asked.length
    await page.getByRole('button', { name: /^Try on/ }).click()
    await page.getByRole('button', { name: 'Ask AI to fix this' }).click()
    await expect.poll(() => asked.length).toBe(before + 1)
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    return asked[before].earlier.map((r: any) => r.endpointUrl.replace('https://api.example.test/', ''))
  }
  // Auto-fill, a template and a cURL command, one over the other, then one typed by hand.
  const release = await autoFill(page, 'https://api.example.test/filled')
  release()
  await expect(address(page)).toHaveValue('https://api.example.test/filled')
  await page.getByRole('button', { name: /Saved requests/ }).first().click()
  await page.getByText('Held', { exact: true }).click()
  await expect(address(page)).toHaveValue('https://api.example.test/from-template')
  await page.getByTestId('curl-paste-open').click()
  await page.getByTestId('curl-paste-input').fill("curl 'https://api.example.test/pasted'")
  await page.getByTestId('curl-paste-submit').click()
  await expect(address(page)).toHaveValue('https://api.example.test/pasted')
  await address(page).fill('https://api.example.test/typed')
  const put = ['one?q={{val}}', 'filled', 'from-template', 'pasted']
  expect(await ask()).toEqual(put)
  // No answer came, and still the model was asked about it.
  await address(page).fill('https://api.example.test/typed-again')
  expect(await ask()).toEqual([...put, 'typed'])
  // Another column's form knows nothing of it.
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await edit(page, 'Other', /example\.test\/other/)
  expect(await ask()).toEqual(['other?q={{val}}'])
})

test('Auto-fill does too, a setting changed while it was working included', async ({ page, context }) => {
  test.setTimeout(60_000)
  const sheetId = await openEdit(await authedApi(), page, context)
  const release = await autoFill(page, 'https://api.example.test/new')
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

test('an Auto-fill that ends after another column was opened changes nothing there', async ({ page, context }) => {
  test.setTimeout(60_000)
  const sheetId = await openEdit(await authedApi(), page, context, 'Phones')
  const release = await autoFill(page, 'https://api.example.test/for-lookup')
  await page.keyboard.press('Escape')
  await expect(address(page)).toHaveCount(0)
  await edit(page, 'Phones', /example\.test\/other/)
  release()
  await expect(page.getByText(NOT_USED)).toBeVisible()
  await expect(address(page)).toHaveValue(/example\.test\/other/)
  await save(page)
  expect(newest(sheetId).requestConfig.url).toBe('https://api.example.test/other?q={{val}}')
})

test('nor on the review step, which showed another request; a new column takes its name', async ({ page, context }) => {
  test.setTimeout(60_000)
  await openEdit(await authedApi(), page, context)
  await page.route('**/api/http/preview', route => route.fulfill({ json: { previewResults: [
    { rowIndex: 0, status: 'success', rawResponse: { x: 1 }, extractedFields: { X: '1' } }] } }))
  const release = await autoFill(page, 'https://api.example.test/never-tried')
  await page.getByRole('button', { name: /^Try on/ }).click()
  await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeVisible()
  release()
  await expect(page.getByText(NOT_USED)).toBeVisible()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(address(page)).toHaveValue(/example\.test\/one/)
  await page.keyboard.press('Escape')

  await openColumnType(page, 'HTTP API')
  await expect(page.getByText('fills the fields below for you')).toHaveCount(1)
  const again = await autoFill(page, 'https://api.example.test/new')
  again()
  await expect(address(page)).toHaveValue('https://api.example.test/new')
  const name = page.getByPlaceholder('e.g., Email Verification, Company Lookup')
  await expect(name).toHaveValue('New name')
  const third = await autoFill(page, 'https://api.example.test/newer')
  await name.fill('Mine')
  third()
  await expect(address(page)).toHaveValue('https://api.example.test/newer')
  await expect(name).toHaveValue('Mine')
})

test('nor while the request is being tried', async ({ page, context }) => {
  test.setTimeout(60_000)
  await openEdit(await authedApi(), page, context)
  let tried = () => {}
  const trying = new Promise<void>(resolve => { tried = resolve })
  await page.route('**/api/http/preview', async route => {
    await trying
    await route.fulfill({ json: { previewResults: [
      { rowIndex: 0, status: 'success', rawResponse: { x: 1 }, extractedFields: { X: '1' } }] } })
  })
  const release = await autoFill(page, 'https://api.example.test/never-tried')
  await page.getByRole('button', { name: /^Try on/ }).click()
  release()
  await expect(page.getByText(NOT_USED)).toBeVisible()
  tried()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(address(page)).toHaveValue(/example\.test\/one/)
})

test('a template keeps the rule and the timeout, unless it has its own', async ({ page, context }) => {
  test.setTimeout(60_000)
  const api = await authedApi()
  const template = { ...answer('https://api.example.test/from-template'), concurrency: 4 }
  const own = { ...template, runIf: '{{val}} is "v2"' }
  for (const [name, config] of Object.entries({ 'No rule': template, 'Own rule': own })) {
    expect((await api.post('/api/http/templates', { data: { name, config } })).ok()).toBeTruthy()
  }
  const sheetId = await openEdit(api, page, context)
  const rule = page.getByTestId('run-if').locator('textarea.font-mono')
  const pick = async (name: string) => {
    await page.getByRole('button', { name: /Saved requests/ }).first().click()
    await page.getByText(name, { exact: true }).click()
    await expect(address(page)).toHaveValue('https://api.example.test/from-template')
  }
  await pick('No rule')
  await expect(rule).toHaveValue(RULE)
  await save(page)
  expect(newest(sheetId)).toMatchObject({ runIf: RULE, batchSize: 4,
    requestConfig: { timeout: 4000, goneColumns: ['Old'], url: 'https://api.example.test/from-template' } })
  await edit(page, 'Lookup', /from-template/)
  await pick('Own rule')
  await expect(rule).toHaveValue('{{val}} is "v2"')
})

test('a saved key the AI added is named with its website, until it is taken out', async ({ page, context }) => {
  test.setTimeout(60_000)
  const api = await authedApi()
  const { tableId } = await seedSheet(api, 1)
  await context.addCookies((await api.storageState()).cookies)
  await page.goto(`${BASE}/table/${tableId}`)
  await openColumnType(page, 'HTTP API')
  const config = { ...answer('https://api.example.test/new'), headers: [{ key: 'X-Api-Key', value: '{{apollo-key}}' }] }
  const savedKeys = { names: ['apollo-key'], website: 'api.example.test' }
  await page.route('**/api/http/generate-config', r => r.fulfill({ json: { config, savedKeys } }))
  const template = { ...config, endpointUrl: 'https://api.example.test/template' }
  const made = await api.post('/api/http/templates', { data: { name: 'With that key', config: template } })
  expect(made.ok()).toBeTruthy()
  const fill = async () => {
    await page.getByPlaceholder(/Look up each company/).fill('company size')
    await page.getByRole('button', { name: 'Auto-fill below' }).click()
    await expect(address(page)).toHaveValue('https://api.example.test/new')
  }
  const note = page.getByTestId('saved-key-note')
  await expect(note).toHaveCount(0)
  await fill()
  await expect(note).toHaveText('AI assist added your saved key apollo-key. Trying this sends it to api.example.test. '
    + 'If it isn\'t for that website, take it out first, under Headers.')
  await page.screenshot({ path: 'test-results/shots/saved-key-note.png' })
  await address(page).fill('https://api.apollo.test/v1')
  await expect(note).toContainText('sends it to the address below.')
  await page.getByRole('button', { name: /^Headers/ }).click()
  await page.locator('input[value="{{apollo-key}}"]').fill('')
  await expect(note).toHaveCount(0)

  // A template with the same key isn't the AI's, and another opening of the form starts without the note.
  await fill()
  await expect(note).toHaveCount(1)
  await page.getByRole('button', { name: /Saved requests/ }).first().click()
  await page.getByText('With that key', { exact: true }).click()
  await expect(address(page)).toHaveValue('https://api.example.test/template')
  await expect(note).toHaveCount(0)
  // The templates' own dialog has slid away (while it does, Escape is for it, and getByRole doesn't see the form).
  await expect(page.locator('[role="dialog"]')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await openColumnType(page, 'HTTP API')
  await expect(address(page)).toHaveValue('')
  await expect(note).toHaveCount(0)
})
