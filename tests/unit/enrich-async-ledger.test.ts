// Tools that answer later: the money. The settled charge gives the run's access token its difference back (its
// spend only ever adds rises on its own); a results call that reports a cost is recorded; a job delivered before
// treg settled it is settled by the sweep later (the ledger, the day, the token and the row's cost corrected once);
// a waterfall's pending job is settled by the sweep too; the one row showing the unsettled hold is corrected once,
// whichever way the job ended (its row failed with the job kept, another run delivered it). The sweep's waits:
// enrich-async-sweep.test.ts.
import assert from 'node:assert/strict'
import { v4 as uuid } from 'uuid'
import {
  addRow, again, db, due, finish, jobOf, jobs, ledgerSum, newRun, ok, pass, reset, sent, spentToday, treg, uid,
  untilDone, config, type EnrichRunConfig, type HTTPRunRow,
} from './enrich-async-kit'

const { settleRound } = await import('../../server/src/services/enrich-async-sweep')
const tokenId = uuid()
db.prepare(`INSERT INTO access_tokens (id, user_id, name, token_hash, token_prefix, scopes)
  VALUES (?, ?, 'agent', ?, 'cubex_pat_x', '["run"]')`).run(tokenId, uid, uuid())
const tokenSpent = () => db.prepare('SELECT enrich_micro FROM token_spend WHERE access_token_id = ?').pluck()
  .get(tokenId) as number | undefined
const later = (min: number) => Date.now() + min * 60_000
const { ENRICH_ASYNC_MAX_POLL_ERRORS } = await import('../../server/src/lib/constants')
const rowCost = (runId: string) => db.prepare('SELECT cost_usd FROM http_results WHERE run_id = ?').pluck()
  .get(runId) as number | undefined
// Status checks that keep failing: the row fails with its job kept, showing what its run held.
async function failChecks(run: HTTPRunRow): Promise<void> {
  treg.statusFails = true
  for (let i = 0; i < ENRICH_ASYNC_MAX_POLL_ERRORS; i++) { due(); await pass(run) }
  treg.statusFails = false
}

await ok("the settled charge gives the run's token the difference back", async () => {
  addRow(0, 6)
  const run = newRun(config, tokenId)
  await pass(run)
  assert.equal(tokenSpent(), 11400, 'the hold counts for the token at once')
  await untilDone(run)
  assert.equal(tokenSpent(), 9500, 'settled: 6 held, 5 delivered')
  assert.equal(spentToday(), ledgerSum(), 'the day still equals the ledger')
  reset()
})

await ok('a results call that reports a cost is recorded in the ledger', async () => {
  treg.resultsCost = 300
  addRow(0, 2)
  const run = newRun()
  await untilDone(run)
  const r = db.prepare("SELECT cost_micro FROM enrichment_calls WHERE attempt = 'r1' AND run_id = ?").pluck()
    .all(run.id)
  assert.deepEqual(r, [300])
  assert.equal(spentToday(), ledgerSum())
  reset()
})

await ok('a job delivered before treg settled it is settled once by the sweep, its row cost corrected', async () => {
  treg.settlePending = true
  const rowId = addRow(0, 6)
  const run = newRun()
  await untilDone(run)
  const job = jobOf(rowId)
  assert.equal(job.state, 'delivered')
  assert.equal(job.settled_micro, null, 'not settled yet: the hold stays counted')
  const cost = () => db.prepare('SELECT cost_usd FROM http_results WHERE run_id = ?').pluck().get(run.id)
  assert.equal(cost(), 0.0114, 'the row shows the hold')
  const before = spentToday()
  // Still pending at treg: asked later, longer each time.
  await settleRound(later(20))
  const waited = db.prepare('SELECT settle_check_at, settle_checks FROM enrichment_async_jobs WHERE id = ?')
    .get(job.id) as { settle_check_at: number; settle_checks: number }
  assert.ok(waited.settle_check_at > later(30) && waited.settle_checks === 1, 'the next ask waits')
  treg.settlePending = false
  sent.length = 0
  await settleRound(later(20))
  assert.equal(sent.length, 0, 'not before its next ask')
  await settleRound(waited.settle_check_at + 1)
  assert.equal(jobOf(rowId).settled_micro, 9500)
  assert.equal(spentToday(), before - 1900)
  assert.equal(cost(), 0.0095, "the row's cost follows the settled charge")
  await settleRound(waited.settle_check_at + 3600_000)
  assert.equal(spentToday(), before - 1900, 'never twice')
  reset()
})

await ok("a waterfall's pending job is recorded and its hold settled by the sweep", async () => {
  treg.pendingWaterfall = true
  const rowId = addRow(0, 1)
  const routed: EnrichRunConfig = {
    ...config, responseMapping: [{ columnName: 'Email', jsonPath: '$.output.email' }],
    enrichment: { ...config.enrichment, kind: 'waterfall', toolId: 'treg.people.email.find', async: undefined,
      list: undefined, toolSnapshot: { ...config.enrichment.toolSnapshot, id: 'treg.people.email.find' } },
  }
  const run = newRun(routed)
  const before = spentToday()
  await pass(run, routed)
  const cellOf = JSON.parse(db.prepare('SELECT data FROM rows WHERE id = ?').pluck().get(rowId) as string)
  assert.match(cellOf.Maps, /^❌ .*answers later/)
  assert.equal(sent.length, 1, 'no other provider asked')
  assert.equal(db.prepare('SELECT reuse_key FROM http_results WHERE run_id = ?').pluck().get(run.id), null)
  const hold = jobOf(rowId)
  assert.deepEqual([hold.state, hold.outcome, hold.reserved_micro], ['failed', 'routed', 5000])
  assert.equal(spentToday(), before + 5000)
  await settleRound(later(20))
  assert.equal(jobOf(rowId).settled_micro, 0, 'released')
  assert.equal(spentToday(), before, 'the hold came back')
  reset()
})

await ok('a row failed with its job kept shows the hold; the sweep corrects that row once it settles', async () => {
  const rowId = addRow(0, 6)
  const run = newRun()
  await pass(run)
  await failChecks(run)
  assert.equal(jobOf(rowId).state, 'running')
  assert.equal(rowCost(run.id), 0.0114, 'the hold of 6 leads')
  // treg finished the job meanwhile; no run follows it.
  jobs.get(jobOf(rowId).job_id)!.status = 'completed'
  await settleRound(later(20))
  assert.equal(jobOf(rowId).settled_micro, 9500)
  assert.equal(rowCost(run.id), 0.0095, 'corrected')
  await settleRound(later(60))
  assert.equal(rowCost(run.id), 0.0095, 'once')
  reset()
})

await ok("a job another run delivered: the starting run's row is corrected once, the other's shows nothing",
  async () => {
  const rowId = addRow(0, 6)
  const first = newRun()
  await pass(first)
  await failChecks(first)
  again(rowId)
  const next = newRun()
  await untilDone(next)
  assert.equal(jobOf(rowId).state, 'delivered')
  assert.equal(jobOf(rowId).run_id, next.id)
  assert.equal(rowCost(first.id), 0.0095, 'the starting row: its hold corrected to the settled charge')
  assert.equal(rowCost(next.id), 0, 'the run that took it over paid nothing for it')
  await settleRound(later(60))
  assert.equal(rowCost(first.id), 0.0095, 'once')
  reset()
})

finish('enrich-async-ledger')
