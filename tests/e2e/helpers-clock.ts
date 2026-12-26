import { expect, type Page } from '@playwright/test'

// Waits that are only the page's own timers (a poll's pause, a retry's wait, a barrier's limit) pass here at once:
// a spec calls page.clock.install() before the page loads, which leaves the page's time running as usual, and then
// moves that time on itself. The server's time doesn't move, and neither do the browser's own limits on a request.

// Moves the page's time on, a second at a time, until `done` holds. Between two steps the page gets a moment of
// real time, so what a timer started (a request, a reload) can answer. Only skipMs pass so, a little more than the wait
// the spec skips; the rest passes in real time. Both count towards limitMs, the most of its own time the page may
// take: a page that takes longer fails, as it would after an ordinary wait of that long.
// Time skipped while a request is out makes that request long to the page. Where the page goes by that (its change
// poll does), wait for the answer first.
export async function passPageTime(page: Page, done: () => Promise<boolean> | boolean,
  { skipMs, limitMs = 15_000 }: { skipMs: number; limitMs?: number }) {
  let left = skipMs
  await expect.poll(async () => {
    if (await done()) return true
    if (left <= 0) return false
    left -= 1_000
    await page.clock.runFor(1_000)
    return done()
  }, { timeout: limitMs - skipMs, intervals: [100] }).toBe(true)
}
