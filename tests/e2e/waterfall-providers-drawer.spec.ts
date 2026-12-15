import { test, expect, APIRequestContext, Page } from '@playwright/test'
import Database from 'better-sqlite3'
import { assertTestDb, authedApi, BASE } from './helpers'
import { mockTreg } from './helpers-treg'
import { callEveryRow, freshTreg, rowsOf, seedCsv } from './helpers-enrich'
import { choose } from './helpers-ui'

// The waterfall drawer lists a treg step's providers, and an email check's verify providers, as the Enrichment
// drawer lists them. Run again from the drawer untouched, the step keeps its order and skips exactly, names the
// list doesn't show too; a provider switched off there is never asked (the stand-in logs every provider it asks).
const GUESS = "{{full_name}}.toLowerCase().replace(' ', '.') + '@' + {{domain}}"
const CHECK = {
  kind: 'verify', accept: 'safest', providerOrder: ['trykitt', 'nosuchverifier'], skipProviders: ['oldverifier'],
}
const FIND = {
  kind: 'enrichment', toolId: 'treg.people.email.find', inputs: { full_name: 'full_name', domain: 'domain' },
  providerOrder: ['hunter', 'nosuchfinder'], skipProviders: ['oldfinder'], stopAtFirst: false,
}
// treg's verify providers in its catalog order: a check run without a list saves them all as its list.
const VERIFIERS = ['contactout', 'trykitt', 'millionverifier', 'dropleads', 'bounceban', 'limadata', 'leadmagic',
  'scrubby', 'tomba', 'hunter', 'zerobounce']
const drawer = (page: Page) => page.getByTestId('waterfall-drawer')
const shot = (page: Page, name: string) =>
  page.screenshot({ path: `test-results/shots/${name}.png`, fullPage: true })
const asked = async (toolId: string) =>
  (await mockTreg.providers()).filter(p => p.toolId === toolId).map(p => p.provider)

callEveryRow()

// A waterfall of one step, run on the first row only so the drawer has rows left to run; then its sheet open.
// Saved names no longer in treg's catalog are written onto the stored run (as an older waterfall would hold them).
async function seed(
  page: Page, api: APIRequestContext, step: Record<string, unknown>, savedPatch?: Record<string, unknown>,
) {
  const { tableId, sheetId } = await seedCsv(api,
    'Name,Website\nMaya Chen,stripe.com\nLeo Martins,notion.so\nAva Patel,figma.com')
  const inputs = [
    { key: 'full_name', label: 'Full name', source: { column: 'Name' } },
    { key: 'domain', label: 'Company domain', source: { column: 'Website' } },
  ]
  const res = await api.post(`/api/waterfall/sheets/${sheetId}/runs`, { data: {
    columnName: 'Work email', resultType: 'email', inputs, fresh: true, rows: { mode: 'all', test: 1 },
    steps: [{ id: 'sdrawer', label: 'Step', ...step }],
  } })
  const run = await res.json()
  expect(res.ok(), JSON.stringify(run)).toBeTruthy()
  await expect.poll(async () => (await (await api.get(`/api/waterfall/runs/${run.runId}`)).json()).status,
    { timeout: 30_000 }).toBe('completed')
  if (savedPatch) {
    const db = new Database(assertTestDb(process.env.DB_PATH))
    try {
      const raw = db.prepare('SELECT config FROM http_runs WHERE id = ?').pluck().get(run.runId) as string
      const cfg = JSON.parse(raw)
      if (savedPatch.choices) cfg.waterfall.steps[0].choices = savedPatch.choices
      if (savedPatch.check) cfg.waterfall.steps[0].check.choices = savedPatch.check
      db.prepare('UPDATE http_runs SET config = ? WHERE id = ?').run(JSON.stringify(cfg), run.runId)
    } finally { db.close() }
  }
  await page.context().addCookies((await api.storageState()).cookies)
  await page.goto(`${BASE}/table/${tableId}`)
  await expect(page.locator('.ag-row[row-index="0"]').first()).toBeVisible({ timeout: 15_000 })
  const stepOf = async () => (await (await api.get(
    `/api/waterfall/sheets/${sheetId}/column-setup?column=Work%20email`)).json()).input.steps[0]
  return { sheetId, stepOf }
}

// Edit Waterfall, the step open, its providers list open: the switch of one provider.
async function openProviders(page: Page, list: RegExp, provider: string) {
  await page.locator('.ag-header-cell').filter({ hasText: 'Work email' }).first().locator('.ag-header-cell-text')
    .first().click()
  await page.getByText('Edit Waterfall').click()
  await expect(drawer(page).getByTestId('waterfall-step')).toHaveCount(1)
  await drawer(page).getByTestId('waterfall-step').getByRole('button', { name: /^Step/ }).click()
  await drawer(page).getByRole('button', { name: list }).click()
  return drawer(page).getByTestId('waterfall-providers').getByRole('switch', { name: `Use ${provider}` })
}

// Run from the drawer; the request it sent.
async function runAll(page: Page, sheetId: string) {
  await expect(drawer(page).getByTestId('waterfall-estimate')).toContainText('a row on average', { timeout: 15_000 })
  const sent = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith(`/sheets/${sheetId}/runs`))
  // The drawer edits a waterfall here: its run button reads "Save and run".
  await drawer(page).getByRole('button', { name: 'Save and run', exact: true }).click()
  await page.getByRole('button', { name: 'Run', exact: true }).last().click()
  await expect(drawer(page).getByTestId('waterfall-run'))
    .toHaveAttribute('data-status', 'completed', { timeout: 30_000 })
  await drawer(page).getByRole('button', { name: 'Done' }).click()
  // Done goes back to the setup; Escape then closes the drawer (pressed again if a busy machine lost it).
  await expect(drawer(page).getByTestId('waterfall-step')).toHaveCount(1)
  await expect(async () => {
    await page.keyboard.press('Escape')
    await expect(drawer(page)).toBeHidden({ timeout: 1_000 })
  }).toPass({ timeout: 10_000 })
  return (await sent).postDataJSON().steps[0]
}

test('an email check\'s providers in the drawer: kept when untouched, one switched off never asked',
  async ({ page }) => {
    test.setTimeout(90_000)
    await page.setViewportSize({ width: 1600, height: 1000 })
    const verify = 'treg.people.email.verify'
    const api = await authedApi()
    await freshTreg(api)
    const { sheetId, stepOf } = await seed(page, api, { choices: { kind: 'formula', formula: GUESS },
      check: { kind: 'verify', accept: 'safest', providerOrder: ['trykitt'] } }, { check: CHECK })
    expect(await asked(verify)).toEqual(['trykitt'])           // the check's order: Kitt AI first, and it answers

    // Untouched: the run sends the check as it was, a name the list doesn't show included, and the estimate notes it.
    const kitt = await openProviders(page, /^Verify providers/, 'Kitt AI')
    await expect(kitt).toHaveAttribute('aria-checked', 'true')
    await expect(drawer(page).getByTestId('waterfall-estimate')).toContainText('nosuchverifier', { timeout: 15_000 })
    await expect(drawer(page).getByTestId('waterfall-estimate')).toContainText('oldverifier')
    await shot(page, 'waterfall-verify-providers')
    expect((await runAll(page, sheetId)).check).toEqual(CHECK)
    // The run saves the list it read (every verifier: the check had none), so a later one asks the same.
    expect((await stepOf()).check).toEqual({ ...CHECK, providers: VERIFIERS })
    expect(await asked(verify)).toEqual(['trykitt', 'trykitt', 'trykitt'])

    // Kitt AI (trykitt) switched off, every row again: never asked, though the check's order puts it first.
    const again = await openProviders(page, /^Verify providers/, 'Kitt AI')
    await again.click()
    await expect(again).toHaveAttribute('aria-checked', 'false')
    await choose(drawer(page).getByLabel('Which of its rows'), 'any')
    const before = (await asked(verify)).length
    await runAll(page, sheetId)
    const after = (await asked(verify)).slice(before)
    expect(after.length).toBeGreaterThanOrEqual(3)
    expect(after).not.toContain('trykitt')
    expect((await stepOf()).check).toEqual({ ...CHECK, skipProviders: ['oldverifier', 'trykitt'],
      providers: VERIFIERS.filter(p => p !== 'trykitt') })
    expect((await rowsOf(api, sheetId)).map(r => r['Work email']))
      .toEqual(['maya.chen@stripe.com', 'leo.martins@notion.so', 'ava.patel@figma.com'])
    await api.dispose()
  })

test('a treg step\'s providers in the drawer: kept when untouched, one switched off never asked', async ({ page }) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 1600, height: 1000 })
  const find = FIND.toolId
  const api = await authedApi()
  await freshTreg(api)
  const { sheetId, stepOf } = await seed(page, api,
    { choices: { ...FIND, providerOrder: ['hunter'], skipProviders: [] } },
    { choices: FIND })
  expect(await asked(find)).toEqual(['hunter'])

  const hunter = await openProviders(page, /^Providers/, 'Hunter')
  await expect(hunter).toHaveAttribute('aria-checked', 'true')
  await expect(drawer(page).getByText('Stop after the first provider')).toBeVisible()
  await expect(drawer(page).getByTestId('waterfall-estimate')).toContainText('nosuchfinder', { timeout: 15_000 })
  await expect(drawer(page).getByTestId('waterfall-estimate')).toContainText('oldfinder')
  const sent = await runAll(page, sheetId)
  expect(sent.choices).toMatchObject({ providerOrder: FIND.providerOrder, skipProviders: FIND.skipProviders })
  expect((await stepOf()).choices).toMatchObject({ providerOrder: FIND.providerOrder, skipProviders: ['oldfinder'] })

  const again = await openProviders(page, /^Providers/, 'Hunter')
  await again.click()
  await choose(drawer(page).getByLabel('Which of its rows'), 'any')
  const before = (await asked(find)).length
  await runAll(page, sheetId)
  const after = (await asked(find)).slice(before)
  expect(after.length).toBeGreaterThanOrEqual(3)
  expect(after).not.toContain('hunter')
  expect((await stepOf()).choices).toMatchObject({ skipProviders: ['oldfinder', 'hunter'] })
  await api.dispose()
})

test('a provider outside the step\'s list is off, and switched on it joins the list', async ({ page }) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 1600, height: 1000 })
  const api = await authedApi()
  await freshTreg(api)
  const listed = ['hunter', 'tomba']
  const { sheetId, stepOf } = await seed(page, api,
    { choices: { ...FIND, providerOrder: ['hunter'], skipProviders: [], providers: listed } })
  expect((await asked(FIND.toolId)).every(p => listed.includes(p))).toBe(true)

  // Prospeo can answer from a name and a domain, but the step's list leaves it out.
  const prospeo = await openProviders(page, /^Providers/, 'Prospeo')
  await expect(prospeo).toHaveAttribute('aria-checked', 'false')
  const providers = drawer(page).getByTestId('waterfall-providers')
  await expect(providers.getByRole('switch', { name: 'Use Tomba' })).toHaveAttribute('aria-checked', 'true')
  await prospeo.click()
  await expect(prospeo).toHaveAttribute('aria-checked', 'true')
  await choose(drawer(page).getByLabel('Which of its rows'), 'any')
  const sent = await runAll(page, sheetId)
  expect(sent.choices.providers).toEqual(['hunter', 'tomba', 'prospeo'])
  expect((await stepOf()).choices.providers).toEqual(['hunter', 'tomba', 'prospeo'])
  await api.dispose()
})

test('"Change tool" starts the new tool with its own providers, none of the old tool\'s switches', async ({ page }) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 1600, height: 1000 })
  const api = await authedApi()
  await freshTreg(api)
  const old = { ...FIND, providerOrder: ['prospeo', 'hunter'], skipProviders: ['datagma'], stopAtFirst: true }
  const { sheetId, stepOf } = await seed(page, api, { choices: old })

  // The old tool's list: Datagma off, stop after the first provider on.
  const datagma = await openProviders(page, /^Providers/, 'Datagma')
  await expect(datagma).toHaveAttribute('aria-checked', 'false')
  await expect(drawer(page).getByLabel(/Stop after the first provider/)).toBeChecked()

  // Another tool that Datagma also serves from a name and a domain: Datagma on, and no stop after the first.
  await drawer(page).getByRole('button', { name: 'Change tool' }).click()
  await drawer(page).getByLabel('Search tools').fill('person profile')
  await drawer(page).getByTestId('waterfall-tool-search')
    .getByRole('button', { name: /^Person from LinkedIn or email/ }).click()
  await drawer(page).getByRole('button', { name: /^Providers/ }).click()
  const list = drawer(page).getByTestId('waterfall-providers')
  await expect(list.getByRole('switch', { name: 'Use Datagma' })).toHaveAttribute('aria-checked', 'true')
  await expect(drawer(page).getByLabel(/Stop after the first provider/)).not.toBeChecked()
  await list.getByRole('switch', { name: 'Use Datagma' }).scrollIntoViewIfNeeded()
  await shot(page, 'waterfall-change-tool-providers')

  // It answers no email, so it gets an answer field; the run sends, and the step stores, none of the old tool's
  // order or switches.
  const { tool } = await (await api.get('/api/enrich/tools/treg.people.enrich')).json()
  await choose(drawer(page).getByLabel('Answer field'), tool.outputs[0].path)
  const sent = await runAll(page, sheetId)
  expect(sent.choices).toMatchObject({
    toolId: 'treg.people.enrich', providerOrder: [], skipProviders: [], stopAtFirst: false,
  })
  const stored = (await stepOf()).choices
  expect(stored.toolId).toBe('treg.people.enrich')
  expect([stored.providerOrder ?? [], stored.skipProviders ?? [], stored.stopAtFirst ?? false]).toEqual([[], [], false])
  await api.dispose()
})

test('"Change tool", then the same tool again, keeps the step\'s provider switches', async ({ page }) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 1600, height: 1000 })
  const api = await authedApi()
  await freshTreg(api)
  const old = { ...FIND, providerOrder: ['prospeo', 'hunter'], skipProviders: ['datagma'], stopAtFirst: true }
  const { sheetId } = await seed(page, api, { choices: old })
  const datagma = await openProviders(page, /^Providers/, 'Datagma')
  await expect(datagma).toHaveAttribute('aria-checked', 'false')
  const name = (await drawer(page).getByTestId('waterfall-tool').locator('p > span').first().textContent())!.trim()

  // Change tool, then pick the very same tool: nothing of the step is lost.
  await drawer(page).getByRole('button', { name: 'Change tool' }).click()
  await drawer(page).getByLabel('Search tools').fill(name)
  await drawer(page).getByTestId('waterfall-tool-search').getByRole('button', { name: new RegExp(`^${name}`) })
    .first().click()
  await drawer(page).getByRole('button', { name: /^Providers/ }).click()
  const list = drawer(page).getByTestId('waterfall-providers')
  await expect(list.getByRole('switch', { name: 'Use Datagma' })).toHaveAttribute('aria-checked', 'false')
  await expect(drawer(page).getByLabel(/Stop after the first provider/)).toBeChecked()
  const sent = await runAll(page, sheetId)
  expect(sent.choices).toMatchObject({
    toolId: 'treg.people.email.find', skipProviders: ['datagma'], stopAtFirst: true,
    inputs: { full_name: 'full_name', domain: 'domain' },
  })
  expect(sent.choices.providerOrder.slice(0, 2)).toEqual(['prospeo', 'hunter'])
  await api.dispose()
})
