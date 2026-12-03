// Status checks of tools that answer later. The tool's own "still going" answer (apollo's phone check answers 404
// with error_code result_pending, its catalog's pending_response) is progress, never an error, however many come;
// one Cubex can't read hides the tool. A status answer that isn't ok counts as no answer: after the most tries the
// row fails, never the run. When those answers say the job can't be found (treg's 404 or 410, the provider's own
// 404), the job ends as gone and the row says a rerun starts a new one; other unreadable answers keep the job for a
// rerun. Past its time limit, the most unreadable checks of the run that started it end the job as expired. Reruns
// past the time limit: enrich-async-rerun.test.ts.
import assert from 'node:assert/strict'
import {
  addRow, again, cell, db, detail, due, finish, inlineConfig, jobOf, newRun, ok, pass, reset, runStatus, sent, starts,
  treg, untilDone,
} from './enrich-async-kit'

const { ENRICH_ASYNC_MAX_POLL_ERRORS } = await import('../../server/src/lib/constants')
const { GONE, UNREADABLE } = await import('../../server/src/services/enrich-async-follow')
const { readAsyncSpec, isPendingAnswer, asyncHiddenReason } = await import('../../server/src/lib/enrich-async')
const DAY = 24 * 3600_000
const back = (rowId: string, ms: number) => db.prepare(`UPDATE enrichment_async_jobs
  SET started_at = started_at - ?, next_check_at = 0 WHERE row_id = ?`).run(ms, rowId)
const apollo = detail('apollo.people.phone.validate').endpoint

await ok("apollo's phone check: its catalog's 404 result_pending reads as still going", () => {
  const read = readAsyncSpec(apollo.async)
  assert.ok('spec' in read, 'shown, not hidden')
  assert.deepEqual(read.spec.pending, { status: 404, path: 'error_code', equals: 'result_pending' })
  assert.equal(isPendingAnswer(read.spec, 404, { error_code: 'result_pending', retry_after_seconds: 10 }), true)
  assert.equal(isPendingAnswer(read.spec, 404, { detail: { error_code: 'result_pending' } }), true,
    "inside treg's error detail too")
  assert.equal(isPendingAnswer(read.spec, 404, { error_code: 'not_found' }), false)
  assert.equal(isPendingAnswer(read.spec, 200, { error_code: 'result_pending' }), false, 'another status')
  assert.equal(asyncHiddenReason(apollo), null)
})

await ok("a still-going answer Cubex can't read hides the tool, in plain words", () => {
  for (const bad of [{ status: '404', path: 'error_code', equals: 'x' }, { status: 404, path: '$..x', equals: 'x' },
    { status: 404, path: 'error_code' }, 'result_pending']) {
    assert.equal(asyncHiddenReason({ ...apollo, async: { ...apollo.async, pending_response: bad } }),
      'answers later (async): its "still going" answer can\'t be read', JSON.stringify(bad))
  }
})

await ok('the tool\'s "still going" answers never count as errors, however many come', async () => {
  const rowId = addRow(0, 1, 'office@acme.example')
  const run = newRun(inlineConfig)
  await pass(run, inlineConfig)
  treg.statusPending = ENRICH_ASYNC_MAX_POLL_ERRORS + 2
  sent.length = 0
  await untilDone(run, inlineConfig, ENRICH_ASYNC_MAX_POLL_ERRORS + 6)
  assert.equal(treg.statusPending, 0, 'every pending answer came')
  assert.equal(sent.filter(s => s.path.endsWith('results.read')).length, ENRICH_ASYNC_MAX_POLL_ERRORS + 4)
  assert.equal(cell(rowId).Email, 'office@acme.example')
  assert.equal(jobOf(rowId).state, 'delivered')
  assert.equal(starts('acme.people.email.verify'), 0)
  reset()
})

const tregGone = (status: number, error: string) =>
  ({ status, body: { detail: { error, message: 'not found' } }, tregError: true })
const goneReplies = [
  ['treg: not in its catalog', tregGone(404, 'catalog_not_found')],
  ['treg: retired', tregGone(410, 'catalog_retired')],
  ["the provider's own 404", { status: 404, body: { error_code: 'not_found' } }],
] as const

for (const [name, reply] of goneReplies) {
  await ok(`a status answer that can't find the job (${name}) ends it as gone after the most tries: never the run`,
    async () => {
      const rowId = addRow(0, 1, 'gone@acme.example')
      const run = newRun(inlineConfig)
      await pass(run, inlineConfig)
      treg.statusReply = reply
      for (let i = 0; i < ENRICH_ASYNC_MAX_POLL_ERRORS; i++) {
        assert.notEqual(runStatus(run.id).status, 'failed', `not after ${i} checks`)
        due(); await pass(run, inlineConfig)
      }
      assert.equal(cell(rowId).Maps, `❌ ${GONE}`)
      assert.deepEqual(runStatus(run.id), { status: 'running', pause_reason: null },
        'done (finalize ends it), not failed')
      assert.deepEqual([jobOf(rowId).state, jobOf(rowId).outcome], ['failed', 'gone'])
      treg.statusReply = null
      again(rowId); sent.length = 0
      await untilDone(newRun(inlineConfig), inlineConfig)
      assert.equal(starts('acme.people.email.verify'), 1, 'a rerun starts a new job')
      assert.equal(jobOf(rowId).state, 'delivered')
      reset()
    })
}

await ok("another answer Cubex can't read fails only the row after the most tries, the job kept", async () => {
  const rowId = addRow(0, 1, 'down@acme.example')
  const run = newRun(inlineConfig)
  await pass(run, inlineConfig)
  treg.statusReply = { status: 400, body: { detail: 'bad request' } }
  for (let i = 0; i < ENRICH_ASYNC_MAX_POLL_ERRORS; i++) { due(); await pass(run, inlineConfig) }
  assert.equal(cell(rowId).Maps, `❌ ${UNREADABLE}`)
  assert.equal(jobOf(rowId).state, 'running', 'the job kept for a rerun')
  reset()
})

await ok('past its time limit, the most unreadable checks of its own run end the job as expired', async () => {
  const rowId = addRow(0, 5)
  const run = newRun()
  await pass(run)
  back(rowId, DAY + 3600_000)
  treg.statusFails = true
  for (let i = 1; i < ENRICH_ASYNC_MAX_POLL_ERRORS; i++) {
    due(); await pass(run)
    assert.equal(jobOf(rowId).state, 'running', `not after ${i}`)
  }
  due(); assert.equal(await pass(run), undefined)
  assert.equal(jobOf(rowId).outcome, 'expired')
  assert.match(cell(rowId).Maps, /^❌ .*never finished/)
  assert.equal(starts(), 1, 'never a second job in the run that started it')
  reset()
})

finish('enrich-async-checks')
