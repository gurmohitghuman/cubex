import { expect, type Page } from '@playwright/test'

// Waits that are only the page's own timers (a poll's pause, a retry's wait, a barrier's limit) pass here at once:
// a spec calls page.clock.install() before the page loads, which leaves the page's time running as usual, and then
// moves that time on itself. The server's time doesn't move, and neither do the browser's own limits on a request.

// Moves the page's time on, a second at a time, until `done` holds. Between two steps the page gets a moment of
// real time, so what a timer started (a request, a reload) can answer. timeoutMs is real time.
export async function passPageTime(page: Page, done: () => Promise<boolean> | boolean, timeoutMs = 15_000) {
  await expect.poll(async () => {
    if (await done()) return true
    await page.clock.runFor(1_000)
    return done()
  }, { timeout: timeoutMs, intervals: [100] }).toBe(true)
}
