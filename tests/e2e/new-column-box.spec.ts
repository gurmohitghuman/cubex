import { test, expect, type Page } from '@playwright/test'
import { authedApi, BASE } from './helpers'
import { seedLookupSheets } from './helpers-lookup'
import { noTransition } from './helpers-ui'

// "+ Add Column" is a fixed box (components/sheet/NewColumnModal.tsx): never taller than the window, its middle
// scrolls, and the buttons (ColumnFormFooter) sit flush on its bottom edge for every choice, long form or short. On a
// phone-wide window the buttons stay inside the box (they wrap) rather than push Cancel off its left edge.

const CHOICES = ['empty', 'clean', 'formula', 'lookup'] as const

async function openDialog(page: Page, table: string, width: number, height: number) {
  await page.setViewportSize({ width, height })
  await page.goto(`${BASE}/table/${table}`)
  await expect(page.locator('.ag-row[row-index="0"]').first()).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: /add new column/i }).click()
  const scroll = page.getByTestId('new-column-scroll')
  await expect(scroll).toBeVisible()
  await noTransition(page)
  return { scroll, box: scroll.locator('..') }
}

test('Add Column: a fixed box whose buttons stay on its bottom edge, and inside it on a phone', async ({
  page, context,
}) => {
  test.setTimeout(120_000)
  const api = await authedApi()
  const s = await seedLookupSheets(api)
  await context.addCookies((await api.storageState()).cookies)

  const { scroll, box } = await openDialog(page, s.leadsTable, 1280, 560)
  for (const choice of CHOICES) {
    await page.getByTestId(`new-column-${choice}`).click()
    const footer = scroll.locator('div.sticky').last()
    await expect(footer).toBeVisible()
    const b = (await box.boundingBox())!, f = (await footer.boundingBox())!
    expect(b.height, `${choice}: never taller than the window`).toBeLessThanOrEqual(560 - 32)
    expect(Math.abs(f.y + f.height - (b.y + b.height)), `${choice}: buttons on the bottom edge`).toBeLessThanOrEqual(1)
  }
  // The long forms scroll under the buttons; the box doesn't grow.
  expect(await scroll.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
  await page.keyboard.press('Escape')

  const phone = await openDialog(page, s.leadsTable, 340, 700)
  await page.getByTestId('new-column-lookup').click()
  // Inside the button row's own edges (the box's padding would hide a small overflow), give or take 2 px of text
  // rounding, which differs between platforms: without the wrap, Cancel went 20 px and more off the box.
  const row = (await phone.scroll.locator('div.sticky').last().locator(':scope > div').boundingBox())!
  for (const name of ['Cancel', 'Add lookup column']) {
    const button = (await phone.scroll.getByRole('button', { name, exact: true }).boundingBox())!
    expect(button.x, `${name} starts inside the row`).toBeGreaterThanOrEqual(row.x - 2)
    expect(button.x + button.width, `${name} ends inside the row`).toBeLessThanOrEqual(row.x + row.width + 2)
  }
})
