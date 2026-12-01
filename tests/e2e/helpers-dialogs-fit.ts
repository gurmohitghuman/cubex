import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { noTransition } from './helpers-ui'

// The dialogs-fit-window specs' check (Modal.tsx: a dialog never grows past the window). At a short window and at
// a laptop's usual page height, a dialog's box is inside the window, and its main button is in view without
// scrolling anything: not the page, not the dialog's own scrolling body.
export const FIT_SIZES = [[1280, 560], [1366, 650]] as const

// The dialog's panel (Headless UI's Dialog.Panel, Modal.tsx) around an element inside it.
export const panelOf = (inside: Locator) =>
  inside.locator('xpath=ancestor-or-self::*[starts-with(@id,"headlessui-dialog-panel")][1]')

export async function expectFits(page: Page, name: string, inside: Locator, main: Locator | null): Promise<void> {
  const panel = panelOf(inside)
  await expect(panel).toBeVisible()
  for (const [w, h] of FIT_SIZES) {
    await page.setViewportSize({ width: w, height: h })
    await noTransition(page)
    const button = main ? await main.first().elementHandle() : null
    const r = await panel.evaluate(async (p, b) => {
      // As the dialog first opens: every scroll position back at its top.
      for (let e: Element | null = p; e; e = e.parentElement) (e as HTMLElement).scrollTop = 0
      p.querySelectorAll<HTMLElement>('*').forEach(e => { if (e.scrollTop) e.scrollTop = 0 })
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
      // The panel's own animations that end (a spinner inside never does).
      await Promise.all(p.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity)
        .map(a => a.finished.catch(() => null)))
      const pr = p.getBoundingClientRect()
      const out = { top: Math.round(pr.top), bottom: Math.round(pr.bottom), btn: '', btnVisible: true,
        cap: getComputedStyle(p).maxHeight }
      if (b) {
        const br = b.getBoundingClientRect()
        let inside = br.top >= -0.5 && br.bottom <= window.innerHeight + 0.5
        // Not scrolled or cut out of view by anything between it and the panel.
        for (let a: HTMLElement | null = b.parentElement; a && inside; a = a === p ? null : a.parentElement) {
          if (getComputedStyle(a).overflowY === 'visible') continue
          const ar = a.getBoundingClientRect()
          if (br.top < ar.top - 0.5 || br.bottom > ar.bottom + 0.5) inside = false
        }
        out.btn = `${Math.round(br.top)}-${Math.round(br.bottom)}`
        out.btnVisible = inside
      }
      return out
    }, button)
    // DIALOGS_SHOTS=<folder>: a screenshot of each dialog at each size, for a pull request.
    if (process.env.DIALOGS_SHOTS) await page.screenshot({ path: `${process.env.DIALOGS_SHOTS}/${name}-${w}x${h}.png` })
    const at = `${name} at ${w}x${h}`
    expect(r.top, `${at}: the box's top is in the window`).toBeGreaterThanOrEqual(0)
    expect(r.bottom, `${at}: the box's bottom is in the window (its cap: ${r.cap})`).toBeLessThanOrEqual(h)
    expect(r.btnVisible, `${at}: its main button (${r.btn}) is in view without scrolling`).toBe(true)
  }
}

export const loaded = (page: Page) =>
  expect(page.locator('.ag-row[row-index="0"]').first()).toBeVisible({ timeout: 15_000 })
export const login = async (api: APIRequestContext, context: { addCookies: (c: never) => Promise<void> }) =>
  context.addCookies((await api.storageState()).cookies as never)
export const header = (page: Page, name: string) => page.locator('.ag-header-cell').filter({ hasText: name }).first()
export async function clearTables(api: APIRequestContext): Promise<void> {
  for (const t of await (await api.get('/api/tables')).json()) await api.delete(`/api/tables/${t.id}`)
}
export async function clearSetups(api: APIRequestContext): Promise<void> {
  for (const s of (await (await api.get('/api/setups')).json()).setups) await api.delete(`/api/setups/${s.id}`)
}
export async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, what: string, ms = 30_000): Promise<T> {
  for (const end = Date.now() + ms; ;) {
    const v = await read()
    if (ok(v)) return v
    if (Date.now() > end) throw new Error(`${what}: ${JSON.stringify(v).slice(0, 300)}`)
    await new Promise(r => setTimeout(r, 300))
  }
}
