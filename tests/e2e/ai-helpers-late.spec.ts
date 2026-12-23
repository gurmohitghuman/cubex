import { test, expect, type Page, type Route } from '@playwright/test'
import { authedApi, BASE, seedSheet } from './helpers'
import { openColumnType } from './helpers-ui'

// "Write the rule" and "Write it with AI" can take minutes on a model that thinks first. An answer that comes after
// the person removed the rule, or typed their own rule or formula, must not replace what they did: a rule that comes
// back would skip rows. But one whose box is only out of sight goes in: without it a run would take every row. The
// model's answers are stubbed and held until the test lets them go.

const RULE = '{{val}} is "v1"', FORMULA = '{{val}}.toUpperCase()'

async function open(page: Page): Promise<void> {
  const api = await authedApi()
  const { tableId } = await seedSheet(api, 3)
  await page.context().addCookies((await api.storageState()).cookies)
  await page.route('**/run-conditions/**/model', r => r.fulfill({ json: { model: 'test/model', source: 'account' } }))
  await page.goto(`${BASE}/table/${tableId}`)
  await expect(page.locator('.ag-row[row-index="0"]').first()).toBeVisible({ timeout: 15_000 })
}
// The next answer to url waits for release(), which returns once the page has it.
async function hold(page: Page, url: string, json: object): Promise<() => Promise<void>> {
  let route: Route | undefined
  await page.route(url, r => { route = r })
  return async () => {
    await expect.poll(() => !!route).toBe(true)
    const done = page.waitForResponse(url)
    await route!.fulfill({ json })
    await (await done).finished()
  }
}

test('a rule that comes after Remove, or after one typed by hand, is not put in', async ({ page }) => {
  await open(page)
  const release = await hold(page, '**/run-conditions/**/generate',
    { model: 'test/model', model_source: 'account', cost_usd: 0.01, check: { rule: RULE } })
  await page.getByRole('button', { name: 'AI Column', exact: true }).click()
  await page.getByRole('button', { name: /Only run if/ }).click()
  const box = page.getByTestId('run-if')
  const ask = async () => {
    await box.getByRole('button', { name: 'Add a rule' }).click()
    await box.getByLabel('Which rows should run').fill('the first one')
    await box.getByRole('button', { name: 'Write the rule' }).click()
  }
  await ask()
  await box.getByRole('button', { name: 'Remove' }).click()
  await release()
  await expect(box).toContainText('Every row runs.')
  await expect(box.getByLabel('Rule', { exact: true })).toHaveCount(0)

  const again = await hold(page, '**/run-conditions/**/generate',
    { model: 'test/model', model_source: 'account', cost_usd: 0.01, check: { rule: RULE } })
  await ask()
  await box.getByLabel('Rule', { exact: true }).fill('{{val}} is not empty')
  await again()
  await expect(box).toContainText(`you changed the rule meanwhile, so yours stays. The AI's: ${RULE}`)
  await box.getByLabel('Rule', { exact: true }).pressSequentially(' ')
  await expect(box).toContainText(`The AI's: ${RULE}`)
  await expect(box.getByLabel('Rule', { exact: true })).toHaveValue('{{val}} is not empty ')
})

test('a formula that comes after one typed by hand is shown, not put in; otherwise it is', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: /add new column/i }).click()
  await page.getByTestId('new-column-formula').click()
  const writer = page.getByTestId('formula-writer'), box = page.getByTestId('formula-text')
  const out = { model: 'test/model', model_source: 'account', cost_usd: 0.01, formula: FORMULA, preview: {} }
  await writer.locator('#formula-words').fill('in capitals')
  const release = await hold(page, '**/formula-columns/write', out)
  await page.getByTestId('formula-write').click()
  await box.fill('{{val}} + "!"')
  await release()
  await expect(writer).toContainText(`you changed the formula meanwhile, so yours stays. The AI's: ${FORMULA}`)
  await expect(box).toHaveValue('{{val}} + "!"')

  const again = await hold(page, '**/formula-columns/write', out)
  await page.getByTestId('formula-write').click()
  await again()
  await expect(box).toHaveValue(FORMULA)
  await expect(writer).toContainText('Written by test/model')
})

const rule = { model: 'test/model', model_source: 'account', cost_usd: 0.01, check: { rule: RULE } }
async function askRule(page: Page): Promise<void> {
  const box = page.getByTestId('run-if')
  await box.getByRole('button', { name: 'Add a rule' }).click()
  await box.getByLabel('Which rows should run').fill('the first one')
  await box.getByRole('button', { name: 'Write the rule' }).click()
}

test('a rule that comes on the review step is the run\'s rule', async ({ page }) => {
  await open(page)
  await openColumnType(page, 'HTTP API')
  await page.getByPlaceholder('https://api.example.com/data').fill('https://api.example.test/one?q={{val}}')
  await page.route('**/api/http/preview', r => r.fulfill({ json: { previewResults: [
    { rowIndex: 0, status: 'success', rawResponse: { x: 1 }, extractedFields: { X: '1' } }] } }))
  const release = await hold(page, '**/run-conditions/**/generate', rule)
  const box = page.getByTestId('run-if')
  if (await box.count() === 0) await page.getByRole('button', { name: /Only run if/ }).click()
  await askRule(page)
  await page.getByRole('button', { name: /^Try on/ }).click()
  const back = page.getByRole('button', { name: 'Back', exact: true })
  await expect(back).toBeVisible()
  await release()
  await back.click()
  if (await box.count() === 0) await page.getByRole('button', { name: /Only run if/ }).click()
  await expect(box.getByLabel('Rule', { exact: true })).toHaveValue(RULE)
})

test('in the waterfall drawer it leaves what was changed while it was written', async ({ page }) => {
  await open(page)
  await openColumnType(page, 'Waterfall')
  const drawer = page.getByTestId('waterfall-drawer')
  await drawer.getByTestId('waterfall-type-email').click()
  const release = await hold(page, '**/run-conditions/**/generate', rule)
  await askRule(page)
  await drawer.getByLabel('Run limit').fill('5')
  await release()
  await expect(drawer.getByTestId('run-if').getByLabel('Rule', { exact: true })).toHaveValue(RULE)
  await expect(drawer.getByLabel('Run limit')).toHaveValue('5')
})
