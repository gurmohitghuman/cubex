// Over 200 lines: one test per dialog, each opening it as a person would, with the data it needs.
// Every dialog stays inside the window (components/Modal.tsx; WORKFLOW "Building": dialogs fit the window): opened
// as a person opens it, at a short window and at a laptop's usual page height, its box is inside the window and its
// main button in view without scrolling (helpers-dialogs-fit.ts). The sheet's dialogs; the hiring, AI visibility,
// social and auto-run ones are in dialogs-fit-window-tables.spec.ts. A new dialog gets a test here.
import { test, expect, type Page, type APIRequestContext } from '@playwright/test'
import { authedApi, seedSheet, importCsv, BASE } from './helpers'
import { makeToken } from './api-v1-run-helpers'
import { seedLeads } from './helpers-dedupe'
import { seedViaWebhook } from './helpers-autorun'
import { mcpClient, call } from './helpers-mcp'
import { Receiver } from './helpers-receiver'
import { twoColumns } from './helpers-column-runs'
import { openColumnType, openDataMenu, openMoreMenu } from './helpers-ui'
import { expectFits, panelOf, loaded, login, header, clearSetups } from './helpers-dialogs-fit'

test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: 1440, height: 900 }) })

test('Remove duplicates: Remove now tab', async ({ page, context }) => {
  test.setTimeout(90_000)
  const api = await authedApi()
  const { tableId } = await seedLeads(api)
  await login(api, context)
  await page.goto(`${BASE}/table/${tableId}`)
  await loaded(page)
  await openDataMenu(page, 'Remove duplicates')
  await expect(page.getByTestId('dedupe-summary')).toContainText('duplicate rows', { timeout: 15_000 })
  await expect(page.getByTestId('dedupe-samples')).toBeVisible()
  await expectFits(page, 'remove-duplicates-now', page.getByTestId('dedupe-summary'), page.getByTestId('dedupe-remove'))
})

test('Remove duplicates: Auto tab', async ({ page, context }) => {
  test.setTimeout(90_000)
  const api = await authedApi()
  const { tableId } = await seedLeads(api)
  await login(api, context)
  await page.goto(`${BASE}/table/${tableId}`)
  await loaded(page)
  await openDataMenu(page, 'Remove duplicates')
  await page.getByTestId('dedupe-tab-auto').click()
  await expect(page.getByTestId('auto-dedupe-column')).toHaveAttribute('data-value', 'Email')
  const save = page.getByTestId('auto-dedupe-save')
  await expectFits(page, 'remove-duplicates-auto', save, save)
})

test('Run columns', async ({ page, context }) => {
  test.setTimeout(180_000)
  const rx = new Receiver()
  await rx.start()
  try {
    const api = await authedApi()
    const client = await mcpClient(await makeToken(api, ['read', 'write', 'run'], 'dialogs fit'))
    const { tableId } = await twoColumns(rx, client, api)
    await login(api, context)
    await page.goto(`${BASE}/table/${tableId}`)
    await expect(header(page, 'Echo ok')).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('data-menu').click()
    await page.getByTestId('run-columns').click()
    const form = page.getByTestId('run-columns-form')
    await expect(form).toBeVisible()
    await form.getByRole('radio', { name: 'All rows' }).check()
    await expect(page.getByTestId('column-run-estimate-row')).toHaveCount(2)
    await expectFits(page, 'run-columns', form, page.getByTestId('run-columns-start'))
  } finally { await rx.stop() }
})

async function seedChain(api: APIRequestContext) {
  const { tableId, sheetId } = await seedSheet(api, 2)
  await api.post(`/api/sheets/${sheetId}/columns`, { data: { columnName: 'Website' } })
  const updates = ['acme.com', 'navy.mil'].map((value, rowIndex) => ({ rowIndex, columnName: 'Website', value }))
  expect((await api.put(`/api/sheets/${sheetId}/data`, { data: { updates } })).ok()).toBeTruthy()
  for (const [column, formula] of [['Domain', '{{Website}}?.split(".")[0]'], ['Label', '{{Domain}} + "!"']]) {
    expect((await api.post(`/api/sheets/${sheetId}/formula-columns`, { data: { column, formula } })).ok()).toBeTruthy()
  }
  return { tableId, sheetId }
}

test('Save setup', async ({ page, context }) => {
  test.setTimeout(120_000)
  const api = await authedApi()
  await clearSetups(api)
  const { tableId } = await seedChain(api)
  await login(api, context)
  await page.goto(`${BASE}/table/${tableId}`)
  await expect(header(page, 'Label')).toBeVisible({ timeout: 15_000 })
  await header(page, 'Label').locator('.ag-header-cell-text').first().click()
  await page.getByRole('menuitem', { name: /Save as setup/ }).click()
  await expect(page.getByTestId('setup-plan')).toContainText('Domain')
  await page.getByTestId('setup-name').fill('Domain label')
  await expect(page.getByTestId('setup-save')).toBeEnabled()
  await expectFits(page, 'save-setup', page.getByTestId('save-setup-form'), page.getByTestId('setup-save'))
})

test('Setup edit dialog', async ({ page, context }) => {
  test.setTimeout(120_000)
  const api = await authedApi()
  await clearSetups(api)
  const { sheetId } = await seedChain(api)
  expect((await api.post(`/api/sheets/${sheetId}/setups`, { data: { name: 'Domain label', columns: ['Label'] } }))
    .status()).toBe(201)
  await login(api, context)
  await page.goto(`${BASE}/settings/setups`)
  await page.getByRole('button', { name: 'Edit Domain label' }).click()
  const name = page.getByTestId('setup-edit-name')
  await expect(name).toBeVisible()
  await expectFits(page, 'setup-edit', name, panelOf(name).getByRole('button', { name: 'Save', exact: true }))
  await clearSetups(api)
})

test('Use setup', async ({ page, context }) => {
  test.setTimeout(120_000)
  const api = await authedApi()
  await clearSetups(api)
  const { tableId, sheetId } = await seedChain(api)
  expect((await api.post(`/api/sheets/${sheetId}/setups`, { data: { name: 'Domain label', columns: ['Label'] } }))
    .status()).toBe(201)
  const other = (await (await api.post(`/api/tables/${tableId}/sheets`, { data: { name: 'Leads' } })).json()).sheet.id
  await api.post(`/api/sheets/${other}/columns`, { data: { columnName: 'Site' } })
  const updates = ['stripe.com', 'figma.com', 'notion.so']
    .map((value, rowIndex) => ({ rowIndex, columnName: 'Site', value }))
  expect((await api.put(`/api/sheets/${other}/data`, { data: { updates } })).ok()).toBeTruthy()
  await login(api, context)
  await page.goto(`${BASE}/table/${tableId}/${other}`)
  await expect(header(page, 'Site')).toBeVisible({ timeout: 15_000 })
  await openMoreMenu(page, 'Use a setup')
  await page.getByTestId('use-setup-option').filter({ hasText: 'Domain label' }).click()
  await expect(page.getByTestId('setup-estimate-error')).toContainText('Website')
  await expectFits(page, 'use-setup', page.getByTestId('use-setup-form'), page.getByTestId('use-setup-start'))
  await clearSetups(api)
})

test('Setup versions', async ({ page, context }) => {
  test.setTimeout(120_000)
  const api = await authedApi()
  const { tableId, sheetId } = await seedSheet(api, 1)
  expect((await importCsv(api, sheetId, 'Name,Website\nAda,acme.com\nBo,navy.mil\n', { replaceData: true })).ok())
    .toBeTruthy()
  const client = await mcpClient(await makeToken(api, ['read', 'write', 'run'], 'dialogs fit versions'))
  await call(client, 'formula_column', { sheet_id: sheetId, column: 'Domain', formula: '{{Website}}?.split(".")[0]' })
  await call(client, 'manage_column', { action: 'describe', sheet_id: sheetId, column: 'Name', description: 'Who' })
  await login(api, context)
  await page.goto(`${BASE}/table/${tableId}`)
  await loaded(page)
  await page.locator('[aria-label^="Sheet options for"]').first().click()
  await page.getByTestId('sheet-setup-versions').click()
  const dialog = page.getByTestId('setup-versions-dialog')
  await expect(dialog).toBeVisible()
  await page.keyboard.type('Before the cleanup')
  await page.getByTestId('setup-version-save').click()
  await expect(page.getByTestId('setup-version-row')).toHaveCount(1)
  await call(client, 'manage_column', { action: 'delete', sheet_id: sheetId, column: 'Domain' })
  await call(client, 'manage_column', { action: 'describe', sheet_id: sheetId, column: 'Name', description: 'Changed' })
  await page.getByTestId('setup-version-compare').click()
  await expect(page.getByTestId('setup-version-section-add_back')).toContainText('Domain')
  await expectFits(page, 'setup-versions', dialog, dialog.getByRole('button', { name: 'Restore this version' }))
})

test('Apply a sample test', async ({ page, context }) => {
  test.setTimeout(120_000)
  const api = await authedApi()
  const { tableId, sheetId } = await seedSheet(api, 1)
  const csv = 'Name,Website\n' + Array.from({ length: 15 }, (_, i) => `name${i},site${i}.com`).join('\n') + '\n'
  expect((await importCsv(api, sheetId, csv, { replaceData: true })).ok()).toBeTruthy()
  const client = await mcpClient(await makeToken(api, ['read', 'write', 'run'], 'dialogs fit test'))
  await call(client, 'formula_column', { sheet_id: sheetId, column: 'Short', formula: '{{Name}}.slice(0, 2)' })
  await login(api, context)
  await page.goto(`${BASE}/table/${tableId}/${sheetId}`)
  await loaded(page)
  await openMoreMenu(page, 'Test changes on sample rows')
  await expect(page.getByTestId('sheet-test-banner')).toContainText('Test copy of')
  const copyId = new URL(page.url()).pathname.split('/').pop()!
  await call(client, 'formula_column', { sheet_id: copyId, column: 'Short', formula: '{{Name}}.slice(0, 5)' })
  await page.waitForTimeout(1_000)
  await page.getByTestId('sheet-test-apply').click()
  const dialog = page.getByTestId('apply-test-dialog')
  await expect(page.getByTestId('apply-test-message')).toContainText('Applying will set up 1 column')
  await expectFits(page, 'apply-test', dialog, dialog.getByTestId('apply-test-confirm'))
  // Specs share one account: the test copy goes, so its sheet can be deleted by the ones after this.
  expect((await api.post(`/api/sheets/${sheetId}/test/discard`)).ok()).toBeTruthy()
})

async function openTemplates(page: Page, api: APIRequestContext, context: { addCookies: (c: any) => Promise<void> }) {
  const { tableId } = await seedSheet(api, 2)
  await login(api, context)
  await page.goto(`${BASE}/table/${tableId}`)
  await loaded(page)
  await openColumnType(page, 'HTTP API')
  await page.getByRole('button', { name: 'Saved requests' }).click()
  const title = page.getByRole('heading', { name: 'Saved requests' })
  await expect(title).toBeVisible()
  return title
}

test('Saved requests: Browse tab, a long list under its search', async ({ page, context }) => {
  test.setTimeout(90_000)
  const api = await authedApi()
  // One name prefix per try: a retry adds its own 12, and the last one's name still matches only one row.
  const prefix = `Fit check ${Date.now()}`
  const made: string[] = []
  for (let i = 0; i < 12; i++) {
    const r = await api.post('/api/http/templates', { data: { name: `${prefix} ${i}`,
      description: 'A template for the dialog check', config: { method: 'GET', url: 'https://example.com/{{val}}' } } })
    expect(r.ok(), await r.text()).toBeTruthy()
    made.push((await r.json()).id)
  }
  const title = await openTemplates(page, api, context)
  const last = page.getByText(`${prefix} 11`, { exact: true })
  await expect(last).toBeVisible()
  const search = page.getByPlaceholder(/Search by name/)
  await expectFits(page, 'http-templates-browse', title, search)
  // Scrolled down to the last template, the search hasn't moved: only the list scrolled.
  const before = (await search.boundingBox())!
  await last.scrollIntoViewIfNeeded()
  const after = (await search.boundingBox())!
  expect(Math.abs(after.y - before.y), 'the search stays put over a scrolled list').toBeLessThanOrEqual(1)
  for (const id of made) await api.delete(`/api/http/templates/${id}`)
})

test('Saved requests: Save tab', async ({ page, context }) => {
  test.setTimeout(90_000)
  const title = await openTemplates(page, await authedApi(), context)
  await page.getByRole('button', { name: 'Save this request' }).last().click()
  const save = page.getByRole('button', { name: 'Save request' })
  await expect(save).toBeVisible()
  await expectFits(page, 'http-templates-save', title, save)
  // A field reached with Tab scrolls clear of the sticky buttons, not under them (the short window, where the form
  // scrolls).
  await page.setViewportSize({ width: 1280, height: 560 })
  const draft = page.getByLabel(/Save as draft/)
  await page.getByPlaceholder(/comma-separated/).focus()
  await page.keyboard.press('Tab')
  await expect(draft).toBeFocused()
  const [field, footer] = [(await draft.boundingBox())!, (await save.locator('xpath=../..').boundingBox())!]
  expect(field.y + field.height, 'the focused field ends above the buttons').toBeLessThanOrEqual(footer.y + 0.5)
})

test('Saved requests: each button in the HTTP API drawer opens its own tab', async ({ page, context }) => {
  test.setTimeout(90_000)
  const title = await openTemplates(page, await authedApi(), context)
  const search = page.getByPlaceholder(/Search by name/), save = page.getByRole('button', { name: 'Save request' })
  const close = page.getByRole('dialog').filter({ has: title }).getByRole('button', { name: 'Close' }).last()
  await expect(search).toBeVisible()
  await close.click()
  await expect(title).toBeHidden()
  // "Save this request" goes straight to the form; "Saved requests" still opens the list after that.
  await page.getByRole('button', { name: 'Save this request' }).click()
  await expect(save).toBeVisible()
  await expect(search).toBeHidden()
  await close.click()
  await expect(title).toBeHidden()
  await page.getByRole('button', { name: 'Saved requests' }).click()
  await expect(search).toBeVisible()
  await expect(save).toBeHidden()
})

test('Saved requests: a name already taken says so, and what was typed stays', async ({ page, context }) => {
  test.setTimeout(90_000)
  const api = await authedApi()
  const taken = `Taken ${Date.now()}`, other = `${taken} too`
  const config = { method: 'GET', url: 'https://example.com/{{val}}' }
  // A draft takes its name as well, though the list doesn't show it.
  const draft = await api.post('/api/http/templates', { data: { name: taken, config, is_draft: true } })
  expect(draft.ok()).toBeTruthy()
  await openTemplates(page, api, context)
  await page.getByRole('button', { name: 'Save this request' }).last().click()
  const name = page.getByPlaceholder(/Debounce API/), about = page.getByPlaceholder(/What this request does/)
  const save = page.getByRole('button', { name: 'Save request' })
  const error = page.getByText(`The name "${taken}" is already taken by another saved request or draft.`)
  await name.fill(taken)
  await about.fill('Checks one address')
  await save.click()
  await expect(error).toBeVisible()
  await expect(name).toHaveValue(taken)
  await expect(about).toHaveValue('Checks one address')
  await name.fill(other)
  await expect(error).toBeHidden()
  await save.click()
  await expect(page.getByText(other, { exact: true })).toBeVisible()
  await expect(page.getByText('Checks one address')).toBeVisible()
  const saved = (await (await api.get('/api/http/templates')).json()).find((t: { name: string }) => t.name === other)
  for (const id of [saved.id, (await draft.json()).id]) await api.delete(`/api/http/templates/${id}`)
})

test('Webhook payload', async ({ page, context }) => {
  test.setTimeout(90_000)
  const api = await authedApi()
  const { tableId } = await seedViaWebhook(api, [{ Name: 'Maya Chen', Website: 'stripe.com' }])
  await login(api, context)
  await page.goto(`${BASE}/table/${tableId}`)
  await loaded(page)
  const marker = page.locator('.ag-header-cell').filter({ hasText: '📥' }).first()
  await expect(marker).toBeVisible()
  const colId = (await marker.getAttribute('col-id'))!
  await page.locator(`.ag-row[row-index="1"] .ag-cell[col-id="${colId}"]`).click()
  const heading = page.getByRole('heading', { name: 'Webhook payload' })
  await expect(heading).toBeVisible()
  const again = page.getByRole('button', { name: 'Add again' })
  await expect(again).toBeVisible()
  await expectFits(page, 'webhook-payload', heading, again)
})
