// Tools that answer later: their results on the way to rows. Staged parts are dropped and released by the read
// that staged them only, never another read's of the same job (two workers, or two runs, reading one file at
// once); results with nowhere to go fail the row without marking the job delivered and drop the read's parts, as
// does a write the run no longer owns; a rerun that replaces many rows moves them to the trash a slice per
// transaction, the rows left being the journal.
import assert from 'node:assert/strict'
import { v4 as uuid } from 'uuid'
import {
  addRow, cell, config, db, dest, due, finish, jobOf, newRun, ok, pass, PLACEHOLDER, reset, sid, uid,
} from './enrich-async-kit'

const { dropStaged, releaseStaged } = await import('../../server/src/services/enrich-async-journal')
const { writeEnrichmentResult } = await import('../../server/src/services/enrich-row-write')
const { addListItemsIn } = await import('../../server/src/services/enrich-list-add')
const { TRASH_SLICE_ROWS } = await import('../../server/src/lib/constants')
const { verdictCells } = await import('../../server/src/lib/enrich-outcome')

const stage = (runId: string, rowId: string, jobId: string, read: string) => db.prepare(`INSERT INTO
    enrichment_list_items (id, user_id, run_id, source_sheet_id, source_row_id, dest_sheet_id, items_json,
    item_count, status, wait_reason, async_job_id, async_read)
    VALUES (?, ?, ?, ?, ?, ?, '{"items":[{"name":"a"}],"copy":{}}', 1, 'pending', 'staged', ?, ?)`)
  .run(uuid(), uid, runId, sid, rowId, dest, jobId, read)
const staged = (jobId: string) => db.prepare(`SELECT COUNT(*) FROM enrichment_list_items WHERE async_job_id = ?
  AND wait_reason = 'staged'`).pluck().get(jobId) as number
const stagedOf = (read: string) => db.prepare(`SELECT COUNT(*) FROM enrichment_list_items WHERE async_read = ?
  AND wait_reason = 'staged'`).pluck().get(read) as number

await ok("dropping a read's staged parts leaves another read's of the same job", () => {
  const run = newRun()
  stage(run.id, 'row-1', 'job-a', 'read-1')
  stage(run.id, 'row-1', 'job-a', 'read-2')
  dropStaged(uid, 'read-1')
  assert.equal(stagedOf('read-1'), 0)
  assert.equal(stagedOf('read-2'), 1)
  assert.equal(releaseStaged(uid, 'read-2', true), 1, "a release counts that read's parts only")
  assert.equal(staged('job-a'), 0)
  reset()
})

await ok("a read of a job's file releases its own parts only, never another read's of the same job", async () => {
  const rowId = addRow(0, 6)
  const run = newRun()
  await pass(run)
  // Another worker (the run resumed elsewhere, or a rerun) is reading the same job's file: its part is staged.
  stage(run.id, rowId, jobOf(rowId).id, 'other-read')
  due(); await pass(run)
  due(); await pass(run)
  assert.equal(jobOf(rowId).state, 'delivered')
  assert.equal(stagedOf('other-read'), 1, "the other read's part is neither dropped nor released")
  const released = db.prepare(`SELECT IFNULL(SUM(item_count), 0) FROM enrichment_list_items
    WHERE async_job_id = ? AND (wait_reason IS NULL OR wait_reason = 'fields')`).pluck().get(jobOf(rowId).id)
  assert.equal(released, 5, "this read's own rows")
  reset()
})

await ok('results with nowhere to go fail the row, keep the job undelivered and drop its parts', async () => {
  const rowId = addRow(0, 6)
  const run = newRun()
  await pass(run)
  due(); await pass(run)
  // The destination sheet went before the job's file was read.
  db.prepare('UPDATE http_runs SET dest_sheet_id = NULL WHERE id = ?').run(run.id)
  due(); await pass(run)
  assert.match(cell(rowId).Maps, /^❌ Rows not added: the sheet for them was deleted/)
  assert.equal(jobOf(rowId).state, 'done', 'not delivered: a rerun with a sheet can still add them')
  assert.equal(staged(jobOf(rowId).id), 0)
  reset()
})

await ok("a release whose sheet is gone drops the job's parts and skips the delivery", () => {
  reset()
  const run = newRun()
  const rowId = addRow(0, 1)
  stage(run.id, rowId, 'job-c', 'read-c')
  db.prepare('UPDATE http_runs SET dest_sheet_id = NULL WHERE id = ?').run(run.id)
  let delivered = false
  const written = writeEnrichmentResult({
    run: { ...run, dest_sheet_id: null }, generation: 1, rowIndex: 0,
    cells: verdictCells('row_skip', 'No rows'), stored: undefined, mapping: [],
    costMicro: 0, request: {}, staged: { read: 'read-c' }, also: () => { delivered = true },
  })
  assert.ok(written)
  assert.equal(delivered, false)
  assert.equal(staged('job-c'), 0)
  assert.match(cell(rowId).Maps, /^❌ Rows not added/)
  reset()
})

await ok("a write the run no longer owns writes nothing and drops that read's staged parts only", () => {
  reset()
  const run = newRun()
  const rowId = addRow(0, 1)
  stage(run.id, rowId, 'job-d', 'read-d')
  stage(run.id, rowId, 'job-d', 'read-e')
  // Stopped (or taken over by a newer worker) while the file was being read.
  db.prepare("UPDATE http_runs SET status = 'paused' WHERE id = ?").run(run.id)
  const written = writeEnrichmentResult({
    run, generation: 1, rowIndex: 0, cells: verdictCells('row_skip', 'No rows'), stored: undefined, mapping: [],
    costMicro: 0, request: {}, staged: { read: 'read-d' },
  })
  assert.equal(written, false)
  assert.equal(stagedOf('read-d'), 0, 'the next read stages its own')
  assert.equal(stagedOf('read-e'), 1, "another read's are left")
  assert.equal(cell(rowId).Maps, PLACEHOLDER, 'the row is left for the resume')
  reset()
})

await ok('a rerun replacing many rows moves them to the trash a slice per transaction', () => {
  reset()
  const source = addRow(0, 1)
  // The row's write journaled its result: its cell says so.
  db.prepare('UPDATE rows SET data = json_set(data, \'$.Maps\', \'➕ Adding 1 row…\') WHERE id = ?').run(source)
  const earlier = newRun()
  const insertRow = db.prepare('INSERT INTO rows (id, sheet_id, user_id, row_index, data) VALUES (?, ?, ?, ?, ?)')
  const from = db.prepare(`INSERT INTO enrichment_list_rows (dest_row_id, user_id, dest_sheet_id, source_sheet_id,
    source_row_id, status_column, run_id) VALUES (?, ?, ?, ?, ?, 'Maps', ?)`)
  const many = TRASH_SLICE_ROWS * 2 + 100
  db.transaction(() => {
    for (let i = 0; i < many; i++) {
      const id = uuid()
      insertRow.run(id, dest, uid, i, JSON.stringify({ Name: `Old ${i}` }))
      from.run(id, uid, dest, sid, source, earlier.id)
    }
  }).immediate()
  const rerun = newRun(config)
  const item = uuid()
  db.prepare(`INSERT INTO enrichment_list_items (id, user_id, run_id, source_sheet_id, source_row_id, dest_sheet_id,
      items_json, item_count, status) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'pending')`)
    .run(item, uid, rerun.id, sid, source, dest, JSON.stringify({ items: [{ name: 'New', email: 'n@x.example' }],
      copy: {} }))
  const outcomes: string[] = []
  for (let i = 0; i < 10; i++) {
    const { out } = db.transaction(() => addListItemsIn(item, { rows: null })).immediate()
    outcomes.push('wait' in out ? out.wait : 'added' in out ? 'added' : 'gone')
    if (outcomes.at(-1) !== 'replacing') break
    assert.equal(cell(source).Maps, '➕ Removing earlier rows…')
  }
  assert.deepEqual(outcomes, ['replacing', 'replacing', 'added'])
  const left = db.prepare('SELECT data FROM rows WHERE sheet_id = ?').pluck().all(dest) as string[]
  assert.deepEqual(left.map(d => JSON.parse(d).Name), ['New'])
  const trashed = db.prepare(`SELECT COUNT(*) FROM trash_rows t JOIN trash_items i ON i.id = t.item_id
    WHERE i.sheet_id = ?`).pluck().get(dest)
  assert.equal(trashed, many, 'every replaced row is in the trash')
  assert.equal(cell(source).Maps, '✅ 1 row added')
  reset()
})

finish('enrich-async-staged')
