import { test, expect, request as pwRequest, type APIRequestContext } from '@playwright/test'
import { authedApi, seedSheet, BASE } from './helpers'
import { openDataMenu } from './helpers-ui'

// The Webhook drawer keeps up while it's open (client/src/components/webhook/useWebhook.ts): an event that arrives
// shows in the field picker and in the source's own words at the same poll, "1 event received" and the URL hidden
// as its warning says, without closing and opening the drawer. Its close button is named Close. The event goes to
// the real public endpoint.

let sender: APIRequestContext
test.beforeAll(async () => { sender = await pwRequest.newContext({ baseURL: BASE }) })
test.afterAll(async () => { await sender?.dispose() })

test('Webhook drawer: a new event updates the count and hides the URL while it stays open',
  async ({ page, context }) => {
  test.setTimeout(60_000)
  const api = await authedApi()
  const { tableId, sheetId } = await seedSheet(api, 1)
  const made = await (await api.post(`/api/sheets/${sheetId}/webhook`, { data: {} })).json()
  const url = new URL(made.source.url, BASE).href
  await context.addCookies((await api.storageState()).cookies)
  await page.goto(`${BASE}/table/${tableId}`)
  await expect(page.locator('.ag-row[row-index="0"]').first()).toBeVisible({ timeout: 15_000 })

  await openDataMenu(page, 'Webhook')
  const drawer = page.getByRole('dialog')
  await expect(drawer.getByText('0 events received')).toBeVisible()
  await expect(drawer.getByText(/Copy this URL now/)).toBeVisible()

  expect((await sender.post(url, { data: { email: 'ada@northwind.example', plan: 'Pro' } })).status()).toBe(202)

  // One poll (every 5 s) brings both: the event in the picker and the count, with the drawer never reopened.
  await expect(drawer.getByText('"ada@northwind.example"')).toBeVisible({ timeout: 12_000 })
  await expect(drawer.getByText('1 event received')).toBeVisible({ timeout: 2_000 })
  await expect(drawer.getByText(/Copy this URL now/)).toHaveCount(0)

  await drawer.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await api.dispose()
})
