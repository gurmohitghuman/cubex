// Tools that answer later with their results inline in the status answer: the row's cells are made from the answer
// in hand, in the pass that receives it, never from the job record's capped copy (a big answer once came back as
// nothing found while it was charged). A job that ended in an earlier pass is asked again (free) for its answer;
// status checks that keep failing stop after a few, failing the row in plain words and keeping the job.
import assert from 'node:assert/strict'
import {
  addRow, again, cell, db, due, finish, inlineConfig, jobOf, newRun, ok, pass, reset, sent, starts, treg, untilDone,
} from './enrich-async-kit'

const { ENRICH_STORED_RAW_MAX_BYTES, ENRICH_ASYNC_MAX_POLL_ERRORS } = await import('../../server/src/lib/constants')
const big = { email: 'office@acme.example', notes: 'n'.repeat(ENRICH_STORED_RAW_MAX_BYTES + 4000) }

await ok('an answer bigger than a stored copy still fills the cells, from the answer in hand', async () => {
  treg.inlineResults = big
  const rowId = addRow(0, 1, 'office@acme.example')
  const run = newRun(inlineConfig)
  await untilDone(run, inlineConfig)
  assert.equal(starts('acme.people.email.verify'), 1)
  assert.equal(cell(rowId).Email, 'office@acme.example', 'filled, not "Not found"')
  assert.equal(jobOf(rowId).state, 'delivered')
  const kept = db.prepare('SELECT answer_json FROM enrichment_async_jobs WHERE row_id = ?').pluck().get(rowId) as
    string | null
  assert.ok(!kept?.includes('nnnnnnnn'), "the record's copy never held the big answer: the cells didn't need it")
  const stored = db.prepare('SELECT response_data FROM http_results WHERE run_id = ?').pluck().get(run.id) as string
  assert.ok(stored.length < big.notes.length, 'the stored answer keeps its usual cap')
  reset()
})

await ok('a job that ended in an earlier pass is asked again for its answer (free) before its cells', async () => {
  treg.inlineResults = { email: 'sales@acme.example' }
  const rowId = addRow(0, 1, 'sales@acme.example')
  const run = newRun(inlineConfig)
  await pass(run, inlineConfig)
  // The job ended at treg and the record says so, but the pass that saw it never wrote the row (a restart).
  db.prepare(`UPDATE enrichment_async_jobs SET state = 'done', outcome = 'success', ended_at = ?, answer_json = NULL
    WHERE row_id = ?`).run(Date.now(), rowId)
  treg.asyncPolls = 0
  sent.length = 0
  assert.equal(await pass(run, inlineConfig), undefined)
  assert.equal(sent.filter(s => s.path.endsWith('results.read')).length, 1, 'one status ask, free')
  assert.equal(cell(rowId).Email, 'sales@acme.example')
  reset()
})

await ok('status checks that keep failing stop, fail the row in plain words, keep the job for a rerun', async () => {
  const rowId = addRow(0, 1, 'x@acme.example')
  const run = newRun(inlineConfig)
  await pass(run, inlineConfig)
  treg.statusFails = true
  for (let i = 0; i < ENRICH_ASYNC_MAX_POLL_ERRORS; i++) { due(); await pass(run, inlineConfig) }
  assert.match(cell(rowId).Maps, /^❌ treg couldn't read the job's status after several tries\. A rerun asks again/)
  const job = db.prepare('SELECT state, errors FROM enrichment_async_jobs WHERE row_id = ?').get(rowId)
  assert.deepEqual(job, { state: 'running', errors: 0 }, 'kept, with fresh tries for a rerun')
  const held = jobOf(rowId).reserved_micro
  assert.ok(held > 0)
  assert.equal(db.prepare('SELECT cost_usd FROM http_results WHERE run_id = ?').pluck().get(run.id), held / 1e6,
    'the row shows the hold its run paid')
  // A rerun picks it up again at no charge.
  treg.statusFails = false
  again(rowId)
  sent.length = 0
  await untilDone(newRun(inlineConfig), inlineConfig)
  assert.equal(starts('acme.people.email.verify'), 0)
  assert.equal(jobOf(rowId).state, 'delivered')
  reset()
})

finish('enrich-async-inline')
