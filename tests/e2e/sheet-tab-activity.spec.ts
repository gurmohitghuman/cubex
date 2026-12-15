import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { authedApi, BASE, seedSheet } from './helpers'
import { bearer, httpConfig, makeToken } from './api-v1-run-helpers'
import { waitRunsSetUp } from './helpers-enrich'
import { Receiver } from './helpers-receiver'

// A sheet tab's dot (components/sheet/SheetTabActivityDot.tsx): while another sheet of the open table has a run
// going, its tab shows a green blinking dot, gray once the run is paused, green again on resume, and none once it is
// stopped, all without a reload; hover says how many. The open sheet's own tab has none while it runs nothing.
const rx = new Receiver()
let api: APIRequestContext
test.describe.configure({ mode: 'serial' })
test.beforeAll(async () => { await rx.start(); api = await authedApi() })
test.afterAll(async () => { await rx.stop() })

// A tab by its sheet's name: its accessible name starts with the name (the dot adds its words after it), and the
// tab's menu button ("Sheet options for ...") doesn't.
const tab = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(`^${name}\\b`) })
const dotOf = (page: Page, name: string) => tab(page, name).getByTestId('sheet-tab-activity')

test('a run on another sheet: green while it goes, gray while paused, gone once stopped', async ({ page }) => {
  test.setTimeout(90_000)
  const { tableId, sheetId } = await seedSheet(api, 3)
  const made = await api.post(`/api/tables/${tableId}/sheets`, { data: { name: 'Notes' } })
  expect(made.ok(), await made.text()).toBeTruthy()
  const notesId = (await made.json()).sheet.id as string
  const runsOn = (await (await api.get(`/api/tables/${tableId}`)).json()).sheets
    .find((s: { id: string }) => s.id === sheetId).name as string
  const v1 = await bearer(await makeToken(api, ['read', 'write', 'run'], 'e2e tab dot'))

  await page.context().addCookies((await api.storageState()).cookies)
  await page.goto(`${BASE}/table/${tableId}/${notesId}`)
  await expect(tab(page, 'Notes')).toHaveAttribute('aria-current', 'page', { timeout: 15_000 })
  await expect(page.getByTestId('sheet-tab-activity')).toHaveCount(0)

  // The receiver keeps every answer back, so the run goes on until it is stopped.
  const release = rx.hold()
  try {
    const start = await v1.post(`/api/v1/sheets/${sheetId}/http-runs`, {
      data: { config: httpConfig(rx.url('/tab-dot/{{val}}'), 'Slow') },
    })
    expect(start.status(), await start.text()).toBe(202)
    const runId = (await start.json()).run_id as string
    await expect(dotOf(page, runsOn)).toHaveAttribute('data-state', 'going', { timeout: 10_000 })
    await expect(dotOf(page, runsOn)).toHaveAttribute('title', '1 run going')
    await expect(dotOf(page, runsOn)).toHaveClass(/animate-pulse/)
    await expect(dotOf(page, 'Notes')).toHaveCount(0)

    await waitRunsSetUp(sheetId)
    expect((await v1.post(`/api/v1/http-runs/${runId}/pause`)).status()).toBe(200)
    await expect(dotOf(page, runsOn)).toHaveAttribute('data-state', 'paused', { timeout: 10_000 })
    await expect(dotOf(page, runsOn)).toHaveAttribute('title', '1 run paused')
    await expect(dotOf(page, runsOn)).not.toHaveClass(/animate-pulse/)

    expect((await v1.post(`/api/v1/http-runs/${runId}/resume`)).status()).toBe(200)
    await expect(dotOf(page, runsOn)).toHaveAttribute('data-state', 'going', { timeout: 10_000 })

    expect((await v1.post(`/api/v1/http-runs/${runId}/cancel`)).status()).toBe(200)
    await expect(page.getByTestId('sheet-tab-activity')).toHaveCount(0, { timeout: 10_000 })
  } finally {
    release()
    await v1.dispose()
  }
})
