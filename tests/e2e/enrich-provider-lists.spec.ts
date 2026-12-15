import { test, expect, Page } from '@playwright/test'
import { authedApi, BASE, makeAccessToken } from './helpers'
import { mockTreg } from './helpers-treg'
import { callEveryRow, freshTreg, seedLeadRows, startRun, waitRun } from './helpers-enrich'
import { call, mcpClient, waitMcpRun } from './helpers-mcp'

// A waterfall asks only the providers in its list. An agent's provider_order is the list: no other provider is
// asked, the run's status names the list, and a rerun asks the same ones. In the app, Edit enrichment shows a
// provider outside the column's list switched off (as one treg adds later would be), and a run from there sends
// only the providers switched on.

const FIND = 'treg.people.email.find'
const LEADS = [
  { Name: 'Maya Chen', Website: 'stripe.com' }, { Name: 'Leo Martins', Website: 'notion.so' },
  { Name: 'Ava Patel', Website: 'figma.com' },
]
const asked = async () => (await mockTreg.providers()).filter(p => p.toolId === FIND).map(p => p.provider)
const drawer = (page: Page) => page.getByTestId('enrich-drawer')

callEveryRow()

test("an agent's provider_order is the only list asked, and a rerun asks the same", async () => {
  test.setTimeout(90_000)
  const api = await authedApi()
  await freshTreg(api)
  const { sheetId } = await seedLeadRows(api, LEADS)
  const client = await mcpClient(await makeAccessToken(api, ['read', 'write', 'run'], 'e2e provider lists'))
  const args = {
    sheet_id: sheetId, tool_id: FIND, column_name: 'Find email', inputs: { full_name: 'Name', domain: 'Website' },
    outputs: [{ field: 'email', column_name: 'Email' }], provider_order: ['tomba', 'moltsets'],
  }
  const est = await call(client, 'run_enrichment', { ...args, estimate_only: true })
  expect(est.providers_on).toEqual(['tomba', 'moltsets'])
  const started = await call(client, 'run_enrichment', { ...args, estimate_only: false })
  await waitMcpRun(client, started.run_id, ['completed'])
  const first = await asked()
  expect(first.length).toBeGreaterThanOrEqual(3)
  expect(new Set(first)).toEqual(new Set(first.filter(p => p === 'tomba' || p === 'moltsets')))
  const status = await call(client, 'get_run', { action: 'status', run_type: 'enrichment', run_id: started.run_id })
  expect(status.enrichment.providers).toHaveLength(2)

  // Every row again, from the column's own setup: the same two providers, nobody else.
  const again = await call(client, 'control_run', {
    run_type: 'enrichment', run_id: started.run_id, action: 'rerun', mode: 'all',
  })
  await waitMcpRun(client, again.run_id, ['completed'])
  const second = (await asked()).slice(first.length)
  expect(second.length).toBeGreaterThanOrEqual(3)
  expect(second.every(p => p === 'tomba' || p === 'moltsets')).toBe(true)
  await client.close()
  await api.dispose()
})

test('Edit enrichment: a provider outside the column\'s list is off, and a run sends only those on',
  async ({ page }) => {
    test.setTimeout(90_000)
    await page.setViewportSize({ width: 1600, height: 1000 })
    const api = await authedApi()
    await freshTreg(api)
    const { tableId, sheetId } = await seedLeadRows(api, LEADS)
    // A column whose list is Kitt AI and Tomba, as a column saved before Hunter joined treg would hold it.
    const runId = await startRun(api, sheetId, {
      toolId: FIND, preset: null, columnName: 'Find email', continueColumn: false,
      inputs: { full_name: { column: 'Name' }, domain: { column: 'Website' } }, cleanDomains: true,
      providerOrder: ['trykitt', 'tomba'], skipProviders: [], providers: ['trykitt', 'tomba'], stopAtFirst: false,
      outputs: [{ key: 'email', path: '$.output.email', columnName: 'Email' }], rows: { mode: 'all', test: true },
      conditions: [], maxCostPerRowUsd: null, spendLimitUsd: null, fresh: false,
    })
    await waitRun(api, runId, ['completed'])
    expect((await asked()).every(p => p === 'trykitt' || p === 'tomba')).toBe(true)

    await page.context().addCookies((await api.storageState()).cookies)
    await page.goto(`${BASE}/table/${tableId}`)
    await expect(page.locator('.ag-row[row-index="0"]').first()).toBeVisible({ timeout: 15_000 })
    await page.locator('.ag-header-cell').filter({ hasText: 'Find email' }).first().locator('.ag-header-cell-text')
      .first().click()
    await page.getByRole('menuitem', { name: /Edit Enrichment/ }).click()
    await expect(page.getByText('Edit enrichment', { exact: true })).toBeVisible({ timeout: 15_000 })
    await drawer(page).getByRole('button', { name: /^Providers/ }).click()
    const list = drawer(page).getByTestId('enrich-providers')
    await expect(list.getByRole('switch', { name: 'Use Kitt AI' })).toHaveAttribute('aria-checked', 'true')
    await expect(list.getByRole('switch', { name: 'Use Tomba' })).toHaveAttribute('aria-checked', 'true')
    await expect(list.getByRole('switch', { name: 'Use Hunter' })).toHaveAttribute('aria-checked', 'false')

    // Hunter switched on and the setup saved (nothing runs): it sends the three.
    await list.getByRole('switch', { name: 'Use Hunter' }).click()
    await expect(list.getByRole('switch', { name: 'Use Hunter' })).toHaveAttribute('aria-checked', 'true')
    const sent = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith(`/sheets/${sheetId}/runs`))
    await drawer(page).getByTestId('enrich-save-setup').click()
    const body = (await sent).postDataJSON()
    expect(body.saveOnly).toBe(true)
    expect([...body.providers].sort()).toEqual(['hunter', 'tomba', 'trykitt'])
    await api.dispose()
  })
