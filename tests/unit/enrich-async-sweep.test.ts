// The settle sweep of tools that answer later (services/enrich-async-sweep.ts). A job whose results were written
// before treg settled its charge is asked about again within minutes, its waits starting over (asks made while it
// still ran pushed them out by hours); each ask that finds it still pending waits twice as long; the settled
// charge gives the difference back to the access token that counted the hold, even after a resume by another
// token, and moves the row's cost by the difference (a waterfall row holds other calls' costs too). Jobs that
// ended are asked first, then the rest in the order they fell due; a job's first ask time is set as it is written.
// The prune: enrich-async-prune.test.ts.
import assert from 'node:assert/strict'
import { v4 as uuid } from 'uuid'
import {
  addRow, config, db, finish, jobOf, newRun, ok, pass, reset, sent, sid, treg, uid, untilDone,
} from './enrich-async-kit'

const { settleRound } = await import('../../server/src/services/enrich-async-sweep')
const { noteRoutedHold } = await import('../../server/src/services/enrich-async-jobs')
const {
  ENRICH_ASYNC_SETTLE_SOON_MS: SOON, ENRICH_ASYNC_SWEEP_FIRST_WAIT_MS: FIRST, ENRICH_ASYNC_SWEEP_BATCH: BATCH,
} = await import('../../server/src/lib/constants')
const MIN = 60_000
const askedRecords = () => sent.filter(s => s.path.startsWith('/calls/')).length
const sweepState = (id: string) => db.prepare('SELECT settle_check_at AS at, settle_checks AS n FROM ' +
  'enrichment_async_jobs WHERE id = ?').get(id) as { at: number; n: number }
const token = (name: string) => {
  const id = uuid()
  db.prepare(`INSERT INTO access_tokens (id, user_id, name, token_hash, token_prefix, scopes)
    VALUES (?, ?, ?, ?, 'cubex_pat_x', '["run"]')`).run(id, uid, name, uuid())
  return id
}
const spentBy = (tokenId: string) => db.prepare('SELECT enrich_micro FROM token_spend WHERE access_token_id = ?')
  .pluck().get(tokenId) as number | undefined

await ok('results written before treg settled: asked again in minutes, then each wait twice the last', async () => {
  const rowId = addRow(0, 6)
  const run = newRun()
  treg.asyncPolls = 1000
  await pass(run)
  const job = jobOf(rowId)
  // A long job: the sweep asked while it ran, each wait longer than the last.
  let now = job.started_at
  for (let i = 0; i < 12; i++) {
    now += 15 * MIN
    if (sweepState(job.id).at <= now) await settleRound(now)
  }
  assert.ok(sweepState(job.id).at - now > 30 * MIN, 'asked while it ran: the next ask is far off')
  treg.asyncPolls = 0
  treg.settlePending = true
  const at = Date.now()
  await untilDone(run)
  assert.equal(jobOf(rowId).state, 'delivered')
  const soon = sweepState(job.id)
  assert.equal(soon.n, 0, 'its waits start over')
  assert.ok(soon.at >= at + SOON && soon.at <= Date.now() + SOON, 'asked again in minutes')
  // Still pending at each ask: 15 minutes, then 30, then 60.
  sent.length = 0
  const waits: number[] = []
  for (let i = 0, t = soon.at; i < 3; i++) {
    await settleRound(t)
    const next = sweepState(job.id).at
    waits.push((next - t) / MIN)
    t = next
  }
  assert.equal(askedRecords(), 3, 'asked even though the job started minutes ago')
  assert.deepEqual(waits, [FIRST / MIN, 2 * FIRST / MIN, 4 * FIRST / MIN])
  treg.settlePending = false
  await settleRound(sweepState(job.id).at)
  assert.equal(jobOf(rowId).settled_micro, 9500)
  reset()
})

await ok('the settled charge goes back to the token that counted the hold, after a resume by another', async () => {
  const a = token('first'), b = token('second')
  const rowId = addRow(0, 6)
  const run = newRun(config, a)
  await pass(run)
  assert.equal(spentBy(a), 11400, 'the hold counts for the token the run started for')
  // Resumed by another token: the run's usage record follows it (migration 045).
  db.prepare('UPDATE http_runs SET access_token_id = ? WHERE id = ?').run(b, run.id)
  assert.equal(db.prepare('SELECT access_token_id FROM run_usage WHERE run_id = ?').pluck().get(run.id), b)
  await untilDone({ ...run, access_token_id: b })
  assert.equal(jobOf(rowId).settled_micro, 9500)
  assert.equal(spentBy(a), 9500, '6 held, 5 delivered: the difference back to the first token')
  assert.ok((spentBy(b) ?? 0) === 0, 'nothing taken from or given to the second')
  reset()
})

await ok("a waterfall row's cost moves by the difference, keeping its other calls' costs", async () => {
  const rowId = addRow(0, 1)
  const runId = uuid()
  db.prepare(`INSERT INTO http_runs (id, sheet_id, user_id, master_column_name, config, status, total_rows,
    processed_rows, worker_generation) VALUES (?, ?, ?, 'Maps', ?, 'completed', 1, 1, 1)`)
    .run(runId, sid, uid, JSON.stringify({ waterfall: {} }))
  // Step 1 cost $0.01 and found nothing; step 2 (a routed treg.* tool) answered pending, holding $0.005.
  db.prepare(`INSERT INTO http_results (id, run_id, user_id, row_index, status, cost_usd)
    VALUES (?, ?, ?, 0, 'completed', 0.015)`).run(uuid(), runId, uid)
  noteRoutedHold({ userId: uid, sheetId: sid, rowId, runId, statusColumn: 'Maps', toolId: 'treg.people.find',
    fingerprint: 'f'.repeat(32), key: 'k1', callId: 'w-1' }, 5000)
  await settleRound(Date.now() + 16 * MIN)
  assert.equal(jobOf(rowId).settled_micro, 0, 'released')
  const cost = db.prepare('SELECT cost_usd FROM http_results WHERE run_id = ?').pluck().get(runId) as number
  assert.equal(cost, 0.01, 'to the micro')
  reset()
})

// Job records as the sweep finds them: each with a start call id treg no longer knows (a 404 settles at the hold).
const insert = db.prepare(`INSERT INTO enrichment_async_jobs (id, user_id, sheet_id, row_id, run_id, start_run_id,
    tool_id, fingerprint, idempotency_key, job_id, reserved_micro, state, started_at, next_check_at, settle_check_at,
    start_call_id) VALUES (?, ?, ?, 'r', 'r', 'r', 't', 'f', ?, ?, 9500, ?, ?, ?, ?, ?)`)
const record = (state: string, startedAt: number, checkAt: number) => {
  const id = uuid()
  insert.run(id, uid, sid, uuid(), uuid(), state, startedAt, startedAt, checkAt, uuid())
  return id
}
const settled = (id: string) =>
  db.prepare('SELECT settled_micro FROM enrichment_async_jobs WHERE id = ?').pluck().get(id) !== null

await ok('jobs that ended are asked first, even behind a backlog of running ones that fell due earlier', async () => {
  db.prepare('DELETE FROM enrichment_async_jobs').run()
  const now = Date.now()
  for (let i = 0; i < BATCH + 5; i++) record('running', now - 3 * 3600_000, now - 45 * MIN)
  const ended = record('delivered', now - 20 * MIN, now - MIN)
  await settleRound(now)
  assert.ok(settled(ended), 'asked in the first look')
  db.prepare('DELETE FROM enrichment_async_jobs').run()
})

await ok('then every due record in the order it fell due, a batch per look', async () => {
  db.prepare('DELETE FROM enrichment_async_jobs').run()
  const now = Date.now()
  const later = Array.from({ length: BATCH }, () => record('running', now - 30 * MIN, now - 10 * MIN))
  const first = record('running', now - 50 * MIN, now - 35 * MIN)
  const notDue = record('running', now - 50 * MIN, now + MIN)
  await settleRound(now)
  assert.ok(settled(first), 'it fell due first')
  assert.equal(later.filter(settled).length, BATCH - 1, 'a batch per look')
  assert.equal(settled(notDue), false)
  db.prepare('DELETE FROM enrichment_async_jobs').run()
})

await ok('a job written as it starts gets its first ask time: one that ended is asked before an older backlog',
  async () => {
  db.prepare('DELETE FROM enrichment_async_jobs').run()
  const now = Date.now()
  for (let i = 0; i < 2 * BATCH + 5; i++) record('running', now - 3 * 3600_000, now - 45 * MIN)
  // A waterfall's job Cubex only settles: written ended, through insertJob (its first ask 15 minutes on).
  const rowId = addRow(0, 1)
  noteRoutedHold({ userId: uid, sheetId: sid, rowId, runId: 'r', statusColumn: 'Maps', toolId: 'treg.people.find',
    fingerprint: 'f'.repeat(32), key: 'k-routed', callId: 'w-routed' }, 5000)
  const routed = jobOf(rowId)
  assert.equal(routed.state, 'failed')
  assert.equal(await settleRound(now + MIN), BATCH, 'not due yet: the backlog goes first')
  assert.equal(settled(routed.id), false)
  await settleRound(now + 20 * MIN)
  assert.ok(settled(routed.id), 'due, and asked before the rest of the backlog')
  db.prepare('DELETE FROM enrichment_async_jobs').run()
  reset()
})

finish('enrich-async-sweep')
