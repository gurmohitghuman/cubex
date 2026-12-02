import { test, expect } from '@playwright/test'
import { authedApi, makeAccessToken, BASE } from './helpers'
import { call, mcpClient } from './helpers-mcp'
import { Receiver } from './helpers-receiver'
import { freshTreg } from './helpers-enrich'
import { twoColumns } from './helpers-column-runs'

// Data → Run columns prices a column whose "Only run if" reads what an earlier chosen column changes at most
// (services/column-run-estimate.ts). The enrichment "Page" (at most $0.00014 a row), saved without running, runs
// only if Label contains "2", which no row holds until Lookup runs again (Label follows Lookup's Short). On all
// rows it shows "up to $0.0005" (3 rows at $0.00014, rounded up) with a note saying why: never "Nothing to run",
// and never "<$0.01", which a ceiling can't be set from.
const rx = new Receiver()
test.beforeAll(() => rx.start())
test.afterAll(() => rx.stop())

test('Run columns: a column whose rule reads what the run changes is priced at most, rounded up', async ({
  page, context,
}) => {
  test.setTimeout(120_000)
  const api = await authedApi()
  await freshTreg(api)
  const client = await mcpClient(await makeAccessToken(api, ['read', 'write', 'run'], 'column-runs-at-most'))
  const { tableId, sheetId } = await twoColumns(rx, client, api)
  await call(client, 'run_enrichment', { sheet_id: sheetId, tool_id: 'treg.people.email.find', column_name: 'Page',
    inputs: { full_name: 'Short', domain: 'Website' }, max_cost_per_row_usd: 0.00014,
    outputs: [{ field: 'email', column_name: 'Page email' }], run_if: '{{Label}} contains "2"', save_only: true })
  await context.addCookies((await api.storageState()).cookies)
  await page.goto(`${BASE}/table/${tableId}`)
  await expect(page.locator('.ag-header-cell').filter({ hasText: 'Page email' }).first())
    .toBeVisible({ timeout: 15_000 })

  await page.getByTestId('data-menu').click()
  await page.getByTestId('run-columns').click()
  const form = page.getByTestId('run-columns-form')
  await expect(form.getByRole('checkbox', { name: 'Page' })).toBeChecked()
  await form.getByRole('radio', { name: 'All rows' }).check()
  const pageRow = page.getByTestId('column-run-estimate-row').filter({ hasText: 'Page' })
  await expect(pageRow).toContainText('up to $0.0005')
  await expect(pageRow).toContainText('3 rows')
  await expect(pageRow).toContainText('At most: its "Only run if" reads columns this run changes, so it may take '
    + 'up to 3 rows.')
  await expect(page.getByTestId('column-run-estimate-total')).toContainText('$0.0005')
  await expect(page.getByTestId('column-run-estimate')).not.toContainText('<$0.01')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(form).toBeHidden()

  expect((await api.delete(`/api/tables/${tableId}`)).ok()).toBeTruthy()
  await api.dispose()
})
