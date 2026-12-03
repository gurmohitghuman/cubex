// The rows a run at its limit still follows (services/enrich-async-rows.ts): found from the job records a page at a
// time by keyset over idx_eaj_sheet (never every record's row id at once: a sheet can hold a million), each ⏳ row
// once per state, within the run's targets; followed at most the run's concurrency at once, never one row twice at
// once, stopping at the first follow that says to (no treg key). A visit of a row whose job is already the run's reads
// it without the write lock (only taking a job over or ending one writes).
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { v4 as uuid } from 'uuid'
import { addRow, config, db, finish, newRun, ok, pass, PLACEHOLDER, reset, sid, uid } from './enrich-async-kit'

const { jobRows, followJobRows } = await import('../../server/src/services/enrich-async-rows')
const { adoptJob } = await import('../../server/src/services/enrich-async-jobs')
type RunRow = import('../../server/src/lib/run-rows').RunRow
const N = 1200

await ok('job rows are paged by keyset, each waiting row once per state, within the targets', async () => {
  reset()
  const ids: string[] = []
  const row = db.prepare('INSERT INTO rows (id, sheet_id, user_id, row_index, data) VALUES (?, ?, ?, ?, ?)')
  const job = db.prepare(`INSERT INTO enrichment_async_jobs (id, user_id, sheet_id, row_id, run_id, start_run_id,
    tool_id, fingerprint, idempotency_key, job_id, state, started_at, next_check_at, settle_check_at)
    VALUES (?, ?, ?, ?, 'r', 'r', ?, 'f', ?, ?, ?, 0, 0, 0)`)
  db.transaction(() => {
    for (let i = 0; i < N; i++) {
      const id = uuid()
      ids.push(id)
      // Every tenth row already has its answer: not followed.
      row.run(id, sid, uid, i, JSON.stringify({ Maps: i % 10 === 9 ? '✅ 5 rows added' : PLACEHOLDER }))
      job.run(uuid(), uid, sid, id, config.enrichment.toolId, uuid(), uuid(), i % 2 ? 'done' : 'running')
    }
    // A row with a second record, and a record of another tool.
    job.run(uuid(), uid, sid, ids[4], config.enrichment.toolId, uuid(), uuid(), 'done')
    job.run(uuid(), uid, sid, ids[6], 'other.tool', uuid(), uuid(), 'running')
  }).immediate()
  const run = newRun()
  const seen: number[] = []
  for await (const r of jobRows(run, config, null)) seen.push(r.rowIndex)
  const waiting = N - N / 10
  assert.equal(seen.length, waiting + 1, 'each waiting row once, the row with two records twice')
  assert.equal(new Set(seen).size, waiting)
  assert.ok(!seen.includes(9))
  const some: number[] = []
  for await (const r of jobRows(run, config, [0, 1, 9, 600, 1199])) some.push(r.rowIndex)
  assert.deepEqual(some.sort((a, b) => a - b), [0, 1, 600])
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT rowid AS k, row_id FROM enrichment_async_jobs
    WHERE sheet_id = ? AND tool_id = ? AND state = ? AND user_id = ? AND rowid > ? ORDER BY rowid LIMIT ?`)
    .all(sid, 't', 'running', uid, 0, 500) as Array<{ detail: string }>
  assert.ok(plan.some(p => /idx_eaj_sheet/.test(p.detail)) && !plan.some(p => /TEMP B-TREE/.test(p.detail)),
    JSON.stringify(plan))
  db.prepare('DELETE FROM enrichment_async_jobs').run()
  reset()
})

await ok('rows are followed at most the concurrency at once, never one row twice at once, until told to stop',
  async () => {
  const at = (i: number, id = `row-${i}`): RunRow => ({ rowIndex: i, rowId: id, data: {} })
  async function* rows(list: RunRow[]) { for (const r of list) yield r }
  let inflight = 0, most = 0
  const busy = new Map<string, number>()
  let twice = false
  const followed: string[] = []
  const follow = async (r: RunRow) => {
    inflight++; most = Math.max(most, inflight)
    busy.set(r.rowId!, (busy.get(r.rowId!) ?? 0) + 1)
    if (busy.get(r.rowId!)! > 1) twice = true
    followed.push(r.rowId!)
    await new Promise(resolve => setTimeout(resolve, 10))
    busy.set(r.rowId!, busy.get(r.rowId!)! - 1)
    inflight--
    return r.rowId === 'stop'
  }
  const list = [at(0), at(1), at(0, 'row-0'), at(2), at(3), at(4), at(5), at(6)]
  assert.equal(await followJobRows(rows(list), 3, follow, () => false), false)
  assert.equal(most, 3)
  assert.equal(twice, false)
  followed.length = 0
  const stopped = await followJobRows(rows([at(0, 'stop'), ...Array.from({ length: 20 }, (_, i) => at(i + 1))]), 1,
    follow, () => false)
  assert.equal(stopped, true)
  assert.deepEqual(followed, ['stop'], 'nothing more read after a follow said to stop')
})

await ok("a visit of a row whose job is already the run's never waits for the write lock", async () => {
  const rowId = addRow(0, 6)
  const run = newRun()
  await pass(run)
  const job = db.prepare('SELECT id, tool_id, fingerprint FROM enrichment_async_jobs WHERE row_id = ?').get(rowId) as
    { id: string; tool_id: string; fingerprint: string }
  // Another connection holds the write lock (a worker writing results).
  const other = new Database(process.env.DB_PATH!)
  other.prepare('BEGIN IMMEDIATE').run()
  try {
    const t = Date.now()
    assert.equal(adoptJob(uid, rowId, job.tool_id, job.fingerprint, run.id)?.id, job.id)
    assert.ok(Date.now() - t < 1000, 'read at once, not after the busy wait')
  } finally {
    other.prepare('ROLLBACK').run()
    other.close()
  }
  db.prepare('DELETE FROM enrichment_async_jobs').run()
  reset()
})

finish('enrich-async-rows')
