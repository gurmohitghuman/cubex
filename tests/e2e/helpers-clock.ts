import { expect, type Page } from '@playwright/test'

// Waits that are only the page's own timers (a poll's pause, a retry's wait, a barrier's limit) pass here at once:
// a spec calls page.clock.install() before the page loads, which leaves the page's time running as usual, and then
// moves that time on itself. The server's time doesn't move, and neither do the browser's own limits on a request.

// Moves the page's time on, a second at a time, until `done` holds. Between two steps the page gets a moment of
// real time, so what a timer started (a request, a reload) can answer. Only pageMs of the page's time pass so, a
// little more than the wait a spec skips: after that it waits in real time, up to timeoutMs, so a page that takes
// far longer than it should still fails.
export async function passPageTime(page: Page, done: () => Promise<boolean> | boolean,
  { timeoutMs = 15_000, pageMs = 8_000 } = {}) {
  let left = pageMs
  await expect.poll(async () => {
    if (await done()) return true
    if (left <= 0) return false
    left -= 1_000
    await page.clock.runFor(1_000)
    return done()
  }, { timeout: timeoutMs, intervals: [100] }).toBe(true)
}
