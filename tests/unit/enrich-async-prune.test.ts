// The prune of tools that answer later (services/enrich-async-sweep.ts pruneRound), a slice at a time. Settled
// records of jobs delivered or failed go after ENRICH_ASYNC_KEEP_DAYS; settled records of jobs never added (running,
// done) a longest time limit later, when a rerun would start a new job anyway; settled records whose row is gone
// (deleted, its sheet purged) at once, the scan moving on through the table look by look. A row in the trash isn't
// gone: its sheet's records stay until the trash holds none of its rows, so a restored row's rerun picks its job
// up. Unsettled records stay for the settle sweep. Staged parts no read will release go too.
import assert from 'node:assert/strict'
import { v4 as uuid } from 'uuid'
import {
  addRow, again, db, dest, finish, jobOf, jobsOf, newRun, ok, pass, reset, sent, sid, starts, treg, uid, untilDone,
} from './enrich-async-kit'

const { pruneRound } = await import('../../server/src/services/enrich-async-sweep')
const { deleteRowsToTrash } = await import('../../server/src/services/trash-rows')
const { restoreFromTrash } = await import('../../server/src/services/trash-actions')
const {
  ENRICH_ASYNC_GONE_SCAN: SCAN, ENRICH_ASYNC_KEEP_DAYS: KEEP, TRASH_SLICE_ROWS: SLICE,
} = await import('../../server/src/lib/constants')
const DAY = 24 * 3600_000
const insert = db.prepare(`INSERT INTO enrichment_async_jobs (id, user_id, sheet_id, row_id, run_id, start_run_id,
    tool_id, fingerprint, idempotency_key, job_id, reserved_micro, state, settled_micro, started_at, next_check_at,
    settle_check_at) VALUES (?, ?, ?, ?, 'r', 'r', 't', 'f', ?, ?, 9500, ?, ?, ?, ?, ?)`)
const add = (rowId: string, n: number, state: string, settled: number | null, days: number) => {
  const at = Date.now() - days * DAY
  db.transaction(() => {
    for (let i = 0; i < n; i++) insert.run(uuid(), uid, sid, rowId, uuid(), uuid(), state, settled, at, at, at)
  }).immediate()
}
const left = () => db.prepare('SELECT COUNT(*) FROM enrichment_async_jobs').pluck().get() as number
const clear = () => { db.prepare('DELETE FROM enrichment_async_jobs').run(); reset() }

await ok('settled records go a slice at a time: ended jobs past the keep days, the others a day later', () => {
  clear()
  const row = addRow(0, 1)
  add(row, SLICE + 50, 'delivered', 1900, KEEP + 10)
  add(row, 5, 'failed', 0, KEEP + 10)
  // Settled, never added, past the keep days and the longest time limit: a rerun would start a new job. Pruned.
  add(row, 4, 'done', 1900, KEEP + 10)
  add(row, 3, 'running', 1900, KEEP + 10)
  // Kept: never added and within a day past the keep days (a rerun can still add them), not settled, too young.
  add(row, 2, 'done', 1900, KEEP + 0.5)
  add(row, 2, 'running', 1900, KEEP + 0.5)
  add(row, 2, 'delivered', null, KEEP + 10)
  add(row, 3, 'delivered', 1900, KEEP - 1)
  assert.equal(pruneRound(), SLICE, 'one slice')
  assert.equal(left(), 62 + 9)
  pruneRound()
  assert.equal(left(), 9)
  assert.equal(pruneRound(), 0)
  const kept = db.prepare(`SELECT state, settled_micro IS NULL AS unsettled, COUNT(*) AS n FROM enrichment_async_jobs
    GROUP BY 1, 2 ORDER BY 1, 2`).all()
  assert.deepEqual(kept, [{ state: 'delivered', unsettled: 0, n: 3 }, { state: 'delivered', unsettled: 1, n: 2 },
    { state: 'done', unsettled: 0, n: 2 }, { state: 'running', unsettled: 0, n: 2 }])
  clear()
})

await ok("settled records of a row that's gone go at once; its unsettled ones wait for their settle", () => {
  clear()
  const live = addRow(0, 1)
  const gone = addRow(1, 1)
  add(live, 2, 'running', 1900, 0)
  add(gone, 3, 'delivered', 1900, 0)
  add(gone, 1, 'running', 1900, 0)
  add(gone, 2, 'running', null, 0)
  // Deleted: in the trash, out of the sheet's rows (a restored row's rerun starts a new job).
  db.prepare('DELETE FROM rows WHERE id = ?').run(gone)
  assert.equal(pruneRound(), 4)
  const rest = db.prepare(`SELECT row_id = ? AS live, settled_micro IS NULL AS unsettled, COUNT(*) AS n
    FROM enrichment_async_jobs GROUP BY 1, 2 ORDER BY 1, 2`).all(live)
  assert.deepEqual(rest, [{ live: 0, unsettled: 1, n: 2 }, { live: 1, unsettled: 0, n: 2 }])
  clear()
})

await ok('the gone-row scan moves on through the table, a page per look, then starts over', () => {
  clear()
  const live = addRow(0, 1)
  const gone = addRow(1, 1)
  add(live, SCAN + 200, 'running', 1900, 0)
  add(gone, 5, 'delivered', 1900, 0)
  db.prepare('DELETE FROM rows WHERE id = ?').run(gone)
  // Wherever an earlier look left the scan, within two pages it reaches the gone row's records.
  let pruned = 0
  for (let i = 0; i < 3 && pruned === 0; i++) pruned = pruneRound()
  assert.equal(pruned, 5)
  assert.equal(left(), SCAN + 200)
  add(gone, 2, 'failed', 0, 0)
  pruned = 0
  for (let i = 0; i < 3 && pruned === 0; i++) pruned = pruneRound()
  assert.equal(pruned, 2, 'after the end it starts over')
  clear()
})

await ok('a row in the trash keeps its records: restored, its rerun picks the job up; once purged, they go',
  async () => {
  clear()
  const row = addRow(0, 5)
  const first = newRun()
  treg.asyncPolls = 50
  await pass(first)
  // The run was cancelled; treg settled the hold meanwhile (as the sweep's ask records), the job still running.
  db.prepare("UPDATE http_runs SET status = 'cancelled' WHERE id = ?").run(first.id)
  db.prepare('UPDATE enrichment_async_jobs SET settled_micro = reserved_micro WHERE row_id = ?').run(row)
  const trash = () => db.transaction(() => deleteRowsToTrash(sid, uid, 'api', { ids: [row] })).immediate().trashId!
  const deleted = trash()
  for (let i = 0; i < 3; i++) pruneRound()
  assert.equal(jobsOf(row).length, 1, 'kept while the row is in the trash')
  await restoreFromTrash(uid, [deleted])
  treg.asyncPolls = 1
  again(row)
  sent.length = 0
  await untilDone(newRun())
  assert.equal(starts(), 0, 'the rerun picked the job up: no second start')
  assert.equal(jobOf(row).state, 'delivered')
  // Deleted again, then the trash emptied: the next looks take the record.
  const purged = trash()
  for (let i = 0; i < 3; i++) pruneRound()
  assert.equal(jobsOf(row).length, 1)
  db.prepare('DELETE FROM trash_rows WHERE item_id = ?').run(purged)
  db.prepare('DELETE FROM trash_items WHERE id = ?').run(purged)
  let pruned = 0
  for (let i = 0; i < 3 && pruned === 0; i++) pruned = pruneRound()
  assert.equal(pruned, 1)
  assert.equal(jobsOf(row).length, 0)
  clear()
})

await ok('staged parts no read will release are pruned; a live read\'s fresh parts are kept', () => {
  const live = newRun()
  const ended = newRun()
  db.prepare("UPDATE http_runs SET status = 'running' WHERE id = ?").run(live.id)
  db.prepare("UPDATE http_runs SET status = 'cancelled' WHERE id = ?").run(ended.id)
  const part = (runId: string, read: string, age: string) => db.prepare(`INSERT INTO enrichment_list_items (id,
      user_id, run_id, source_sheet_id, source_row_id, dest_sheet_id, items_json, item_count, status, wait_reason,
      async_job_id, async_read, created_at) VALUES (?, ?, ?, ?, 'r', ?, '{"items":[],"copy":{}}', 0, 'pending',
      'staged', 'j', ?, datetime('now', ?))`).run(uuid(), uid, runId, sid, dest, read, age)
  part(live.id, 'fresh', '-1 minutes')
  part(live.id, 'stale', '-2 days')
  part(ended.id, 'ended', '-1 minutes')
  pruneRound()
  const reads = db.prepare(`SELECT async_read FROM enrichment_list_items WHERE wait_reason = 'staged'`).pluck().all()
  assert.deepEqual(reads, ['fresh'])
  reset()
})

finish('enrich-async-prune')
