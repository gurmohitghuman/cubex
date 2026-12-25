import { test, expect } from '@playwright/test'
import Database from 'better-sqlite3'
import { assertTestDb, authedApi } from './helpers'
import { freshTreg, startRun, verifiedEmailRun, waitRun } from './helpers-enrich'
import { autorunRuns, byName, seedViaWebhook, setAutorun, waitRow } from './helpers-autorun'

// Auto-run adds a run per batch of rows, so a busy column has many runs. The
// sheet's run list (GET /api/http/runs, read on every load) stays bounded:
// the active runs plus the newest run of each column (Verification 18).

// Auto-run's sweep starts at most one run per column every half second here, so most of the 50 are copies, in the
// test database, of one it ran: the list reads them the same way.
const RUNS = 50
const COPIES = 40
function copyRun(id: string) {
  const db = new Database(assertTestDb(process.env.DB_PATH), { timeout: 20_000 })
  try {
    const columns = (db.pragma('table_info(http_runs)') as Array<{ name: string }>).map(c => `"${c.name}"`)
    const values = columns.map(c => (c === '"id"' ? '? || id' : c))
    const copy = db.prepare(`INSERT INTO http_runs (${columns.join(', ')})
      SELECT ${values.join(', ')} FROM http_runs WHERE id = ?`)
    db.transaction(() => { for (let i = 0; i < COPIES; i++) copy.run(`copy${i}-`, id) }).immediate()
  } finally { db.close() }
}

test('the runs list stays bounded after 50 auto-runs', async () => {
  test.setTimeout(240_000)
  const api = await authedApi()
  await freshTreg(api)
  const { sheetId, deliver } = await seedViaWebhook(api, [{ Name: 'Maya Chen', Website: 'stripe.com' }])
  await waitRun(api, await startRun(api, sheetId, verifiedEmailRun()), ['completed'])
  await setAutorun(api, sheetId, { column: 'Work email', enabled: true, dailyCapUsd: 5 })
  for (let i = 0; i < RUNS - COPIES; i++) {
    // Older than the last run auto-run starts.
    if (i === RUNS - COPIES - 1) copyRun(autorunRuns(sheetId)[0].id)
    await deliver({ Name: `Person ${i}`, Website: 'stripe.com' })
    await waitRow(api, sheetId, byName(`Person ${i}`), r => (r['Work email'] ?? '').startsWith('✅'))
  }
  expect(autorunRuns(sheetId).length).toBe(RUNS)
  const res = await api.get('/api/http/runs', { params: { sheetId } })
  expect(res.ok()).toBeTruthy()
  const runs = await res.json() as Array<{ id: string; master_column_name: string }>
  expect(runs).toHaveLength(1)
  expect(runs[0].id).toBe(autorunRuns(sheetId).at(-1)!.id)
  await api.dispose()
})
