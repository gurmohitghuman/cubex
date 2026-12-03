import { test, expect } from '@playwright/test'
import { authedApi, BASE } from './helpers'
import { freshTreg } from './helpers-enrich'
import { column } from './helpers-setups'

// A local business table in the app (components/local/): the dashboard's dialog shows each step's most a business
// and what finding costs; one press makes the table and starts the search, opening on Businesses, which fills.
// The banner names the table's filters, leads to its sheets, opens Run columns for Research (the Matches view's
// rows ticked), and Find businesses shows the cost again.
test('Find local businesses: the dialog, one press finds them, Research, Find businesses again', async ({
  page, context,
}) => {
  test.setTimeout(120_000)
  const api = await authedApi()
  await freshTreg(api)
  for (const t of await (await api.get('/api/tables')).json()) await api.delete(`/api/tables/${t.id}`)
  await context.addCookies((await api.storageState()).cookies)
  await page.goto(`${BASE}/`)
  await page.getByTestId('local-open').click()
  const dialog = page.getByTestId('local-dialog')
  await expect(dialog).toContainText(/Emails and socials · \$0\.0012 a business/, { timeout: 15_000 })
  await expect(dialog).toContainText(/Maps rank · \$0\.0064 a business/)
  const go = dialog.getByTestId('local-create')
  await expect(go).toBeDisabled()
  await expect(dialog.getByTestId('local-cost')).toHaveText('Say what kind of business.')
  await dialog.getByLabel('What kind of business').fill('plumbers')
  await dialog.getByLabel('Where').fill('Sydney')
  await dialog.getByLabel('Country').selectOption('AU')
  await dialog.getByRole('checkbox', { name: 'Live Meta ads' }).check()
  await expect(dialog.getByRole('checkbox', { name: 'Emails and socials' })).toBeChecked()
  await dialog.getByRole('checkbox', { name: 'Only businesses with no website' }).check()
  await expect(dialog.getByTestId('local-cost'))
    .toHaveText('Finding up to 100 businesses costs at most $0.00023 from your treg balance. Research runs later, '
      + 'its cost shown first.')
  await go.click()

  const banner = page.getByTestId('local-banner')
  await expect(banner).toContainText('Local businesses: plumbers', { timeout: 30_000 })
  await expect(banner).toContainText('Matches: no website')
  await expect(banner.getByTestId('local-next')).toContainText('Research runs the steps on the businesses')
  await expect(page).toHaveURL(/\/table\/[^/]+\/[^/]+$/)
  const sheetId = new URL(page.url()).pathname.split('/').pop()!
  // The search adds five; the sheet opens on Matches (no website), so two stay in view once Domain is worked out.
  await expect.poll(async () => (await column(api, sheetId, 'Name')).sort(), { timeout: 30_000 })
    .toEqual(['Sydney plumbers 2', 'Sydney plumbers 3'])
  await expect(page.getByTestId('local-find-confirm')).toHaveCount(0)

  await banner.getByTestId('local-research').click()
  const form = page.getByTestId('run-columns-form')
  await expect(form).toBeVisible()
  await expect(form.getByTestId('run-columns-in-filter')).toBeChecked()
  await page.keyboard.press('Escape')
  await expect(form).toBeHidden()

  await banner.getByRole('button', { name: 'Searches' }).click()
  await expect(page.locator('.ag-cell').filter({ hasText: 'Sydney, Australia' }).first())
    .toBeVisible({ timeout: 15_000 })
  await page.getByTestId('local-find').click()
  const confirm = page.getByTestId('local-find-confirm')
  await expect(confirm).toContainText('Searches Google Maps for 1 area on Searches, adding up to 100 businesses')
  await expect(confirm.getByTestId('local-find-cost')).toContainText('never more')
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirm).toBeHidden()
  for (const t of await (await api.get('/api/tables')).json()) await api.delete(`/api/tables/${t.id}`)
  await api.dispose()
})
