// Tools that answer later: a job is never started twice and never lost. A resume past treg's 24 h replay window
// picks up the old job (one readable status check before calling it expired; one unreadable check doesn't)
// instead of starting a second, unfollowed one; a new start's key counts on from the row's earlier jobs (one treg
// answered with no call id too), so it never matches one, even once their records are pruned, and a start whose
// answer never came is sent again with its key; a second job under one key gets its own record; a cancelled run's
// job is picked up by the next run, but never one another live run follows; a rerun with changed inputs starts a new
// job and the sweep settles the old one's hold.
// Over 200 lines: the key and pick-up rules of one row's jobs, each case on the same kit and helpers.
import assert from 'node:assert/strict'
import {
  addRow, again, cell, config, db, due, finish, forgetKeys, jobOf, jobs, jobsOf, ledgerSum, newRun, ok, pass,
  PLACEHOLDER, reset, sent, sid, spentToday, starts, treg, uid, untilDone, type HTTPRunRow,
} from './enrich-async-kit'

const { insertJob, waitingJobs } = await import('../../server/src/services/enrich-async-jobs')
const { settleRound } = await import('../../server/src/services/enrich-async-sweep')
const DAY = 24 * 3600_000
const back = (rowId: string, ms: number) => db.prepare(`UPDATE enrichment_async_jobs
  SET started_at = started_at - ?, next_check_at = 0 WHERE row_id = ?`).run(ms, rowId)
const attempts = (rowId: string) => db.prepare(`SELECT DISTINCT attempt FROM enrichment_calls
  WHERE row_id = ? AND attempt GLOB 'j[0-9]*' ORDER BY attempt`).pluck().all(rowId) as string[]

await ok('a resume past a day checks the old job once and adds its results: no second start', async () => {
  const rowId = addRow(0, 6)
  const run = newRun()
  await pass(run)
  const first = jobOf(rowId)
  // treg forgot the key (its window passed) and the job finished meanwhile.
  forgetKeys()
  back(rowId, DAY + 3600_000)
  jobs.get(first.job_id)!.status = 'completed'
  sent.length = 0
  assert.equal(await pass(run), undefined)
  assert.equal(starts(), 0, 'never started again')
  assert.equal(jobsOf(rowId).length, 1)
  assert.equal(jobOf(rowId).state, 'delivered')
  assert.equal(cell(rowId).Maps, '➕ Adding 5 rows…')
  reset()
})

await ok('one still running past its time limit is checked once, then called expired', async () => {
  const rowId = addRow(0, 6)
  const run = newRun()
  await pass(run)
  back(rowId, DAY + 3600_000)
  treg.asyncPolls = 99
  sent.length = 0
  await pass(run)
  assert.equal(sent.filter(s => s.path.endsWith('job.status')).length, 1, 'one check first')
  assert.equal(starts(), 0)
  assert.equal(jobOf(rowId).outcome, 'expired')
  assert.match(cell(rowId).Maps, /^❌ .*never finished/)
  reset()
})

await ok("past its time limit, one check with no readable answer doesn't expire the job: a later one adds it",
  async () => {
  const before = ledgerSum()
  const rowId = addRow(0, 5)
  const run = newRun()
  await pass(run)
  const first = jobOf(rowId)
  // The run stopped for over a day; the job finished at treg meanwhile, and the one check gets a 502.
  back(rowId, DAY + 3600_000)
  jobs.get(first.job_id)!.status = 'completed'
  treg.statusFails = true
  await pass(run)
  assert.equal(jobOf(rowId).state, 'running', 'not expired')
  assert.equal(cell(rowId).Maps, PLACEHOLDER)
  sent.length = 0
  assert.ok(await pass(run), 'the next check waits until it is due')
  assert.equal(sent.length, 0)
  treg.statusFails = false
  await untilDone(run)
  assert.equal(starts(), 0, 'never a second job')
  assert.equal(jobsOf(rowId).length, 1)
  assert.equal(jobOf(rowId).state, 'delivered')
  assert.equal(ledgerSum() - before, 9500, 'one hold of 5 leads, never a second')
  reset()
})

await ok('a job another live run follows stays its own: a second column of the same request starts one', async () => {
  const rowId = addRow(0, 5)
  const run = newRun()
  await pass(run)
  const first = jobOf(rowId)
  // Another column of the same tool and request, its run live at the same time.
  db.prepare(`UPDATE rows SET data = json_set(data, '$."Maps 2"', ?) WHERE id = ?`).run(PLACEHOLDER, rowId)
  const otherId = db.prepare(`INSERT INTO http_runs (id, sheet_id, user_id, master_column_name, config, status,
      total_rows, processed_rows, worker_generation, dest_sheet_id)
    SELECT lower(hex(randomblob(16))), sheet_id, user_id, 'Maps 2', config, 'running', 1, 0, 1, dest_sheet_id
    FROM http_runs WHERE id = ? RETURNING id`).pluck().get(run.id) as string
  const other = db.prepare('SELECT * FROM http_runs WHERE id = ?').get(otherId) as HTTPRunRow
  await pass(other, config)
  assert.equal(starts(), 2, 'its own job')
  assert.equal(db.prepare('SELECT run_id FROM enrichment_async_jobs WHERE id = ?').pluck().get(first.id), run.id,
    'the first run keeps following its job')
  // Back to the first run: it follows its own job, never the other's.
  due(); await pass(run)
  const mine = db.prepare('SELECT run_id FROM enrichment_async_jobs WHERE row_id = ? ORDER BY started_at, rowid')
    .pluck().all(rowId)
  assert.deepEqual(mine, [run.id, other.id])
  db.prepare("UPDATE http_runs SET status = 'cancelled' WHERE id = ?").run(other.id)
  reset()
})

await ok("a new start's key counts on from the row's jobs, so it never matches an earlier one", async () => {
  const rowId = addRow(0, 6)
  const run = newRun()
  await untilDone(run)
  // The same run asked again (its key scope is the same): a second start, with a key of its own.
  again(rowId)
  await pass(run)
  const both = jobsOf(rowId)
  assert.equal(both.length, 2)
  assert.notEqual(both[0].idempotency_key, both[1].idempotency_key)
  assert.notEqual(both[0].job_id, both[1].job_id)
  // The prune took both records (the ledger keeps its rows): the next start still counts on, never back to j1,
  // whose key treg could still replay with the first job.
  await untilDone(run)
  db.prepare('DELETE FROM enrichment_async_jobs WHERE row_id = ?').run(rowId)
  again(rowId)
  await pass(run)
  assert.ok(!both.some(j => j.job_id === jobOf(rowId).job_id), 'a new job, never a replay of an old one')
  assert.deepEqual(attempts(rowId), ['j1', 'j2', 'j3'])
  reset()
})

await ok('a start treg answered with no call id still counts: the next start never sends its key', async () => {
  treg.startUnmetered = true
  const rowId = addRow(0, 6)
  const run = newRun()
  await untilDone(run)
  assert.deepEqual(attempts(rowId), [], 'no ledger row for it')
  again(rowId)
  await pass(run)
  const keys = sent.filter(s => s.path.endsWith('job.start')).map(s => s.key)
  assert.equal(keys.length, 2)
  assert.notEqual(keys[0], keys[1], 'a key of its own')
  const [first, second] = jobsOf(rowId)
  assert.notEqual(first.job_id, second?.job_id, 'a second job, never a replay of the first')
  reset()
})

await ok('a start whose answer never came (a crash) is sent again with the same key: treg replays its job',
  async () => {
  const rowId = addRow(0, 6)
  const run = newRun()
  await pass(run)
  const first = jobOf(rowId)
  const key = sent.find(s => s.path.endsWith('job.start'))!.key
  // As if the process stopped once the start was sent: nothing of it recorded.
  db.prepare('DELETE FROM enrichment_async_jobs WHERE row_id = ?').run(rowId)
  db.prepare('DELETE FROM enrichment_calls WHERE row_id = ?').run(rowId)
  sent.length = 0
  await pass(run)
  assert.equal(sent.find(s => s.path.endsWith('job.start'))!.key, key, 'the same key')
  assert.equal(jobOf(rowId).job_id, first.job_id, "treg's replay: the same job, no second one")
  reset()
})

await ok('a second job under one key gets its own record, never dropped', () => {
  const base = {
    userId: uid, sheetId: 's', rowId: 'r-dup', runId: 'run-dup', statusColumn: null, toolId: 't', fingerprint: 'f',
    key: 'k-dup', callId: 'c1', reservedMicro: 100, startedAt: Date.now(), nextCheckAt: Date.now(), answer: null,
  }
  insertJob({ ...base, jobId: 'job-a' })
  insertJob({ ...base, jobId: 'job-a' })
  insertJob({ ...base, jobId: 'job-b', callId: 'c2' })
  const ids = db.prepare("SELECT job_id FROM enrichment_async_jobs WHERE idempotency_key = 'k-dup' ORDER BY job_id")
    .pluck().all()
  assert.deepEqual(ids, ['job-a', 'job-b'], 'a replay finds its record; another job gets one')
  db.prepare("DELETE FROM enrichment_async_jobs WHERE idempotency_key = 'k-dup'").run()
})

await ok("a cancelled run's job waits for nothing and is picked up by the next run at no second charge", async () => {
  const rowId = addRow(0, 6)
  const run = newRun()
  await pass(run)
  assert.equal(waitingJobs(run.id, uid), 1)
  db.prepare("UPDATE http_runs SET status = 'cancelled' WHERE id = ?").run(run.id)
  assert.equal(waitingJobs(run.id, uid), 0, 'a cancelled run waits for nothing')
  const before = spentToday()
  sent.length = 0
  const next = newRun()
  await untilDone(next)
  assert.equal(starts(), 0)
  assert.equal(jobOf(rowId).state, 'delivered')
  assert.equal(jobOf(rowId).run_id, next.id)
  assert.equal(spentToday(), before - 1900, 'only the settled correction: 6 held, 5 delivered')
  reset()
})

await ok('changed inputs start a new job; the sweep settles the old one no run follows', async () => {
  const rowId = addRow(0, 6)
  await pass(newRun())
  const old = jobOf(rowId)
  db.prepare("UPDATE rows SET data = json_set(data, '$.Query', 'Roofer') WHERE id = ?").run(rowId)
  sent.length = 0
  await pass(newRun())
  assert.equal(starts(), 1, 'other inputs: another job')
  assert.equal(jobsOf(rowId).length, 2)
  // The old job ends at treg; nothing follows it.
  jobs.get(old.job_id)!.status = 'completed'
  const before = spentToday()
  sent.length = 0
  assert.equal(await settleRound(Date.now()), 0, 'too young to ask yet')
  const settled = await settleRound(Date.now() + 20 * 60_000)
  assert.ok(settled >= 1)
  assert.ok(sent.every(s => s.path.startsWith('/calls/')), 'the sweep reads call records only (free)')
  const row = db.prepare('SELECT settled_micro, state FROM enrichment_async_jobs WHERE id = ?').get(old.id)
  assert.deepEqual(row, { settled_micro: 9500, state: 'running' })
  assert.equal(spentToday(), before - 1900, 'the old hold corrected')
  // Settled once: asking again changes nothing.
  await settleRound(Date.now() + 40 * 60_000)
  assert.equal(db.prepare("SELECT COUNT(*) FROM enrichment_calls WHERE attempt = 's1' AND idempotency_key = ?")
    .pluck().get(old.idempotency_key), 1)
  due()
  reset()
})

finish('enrich-async-keys')
