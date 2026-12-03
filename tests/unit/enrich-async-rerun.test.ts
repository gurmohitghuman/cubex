// Reruns of tools that answer later past the job's time limit (treg gives a job up after it). A rerun takes over
// another run's job whatever its age and asks first: one that finished is delivered; one treg gave up (still going,
// can't be found, or the most unreadable checks) ends as expired, and another job of the same request still to
// deliver is taken over, else a new one starts in the same visit, under a new key. A check with no readable answer
// waits until the next is due, and a run at a limit starts no new job.
import assert from 'node:assert/strict'
import {
  addRow, cell, config, db, due, finish, inlineConfig, jobOf, jobs, jobsOf, newRun, ok, pass, PLACEHOLDER, reset,
  runStatus, sent, setDailyLimitMicro, spentToday, starts, treg, uid, untilDone, type HTTPRunRow, type JobRow,
} from './enrich-async-kit'

const { ENRICH_ASYNC_MAX_POLL_ERRORS } = await import('../../server/src/lib/constants')
const DAY = 24 * 3600_000
const back = (rowId: string, ms: number) => db.prepare(`UPDATE enrichment_async_jobs
  SET started_at = started_at - ?, next_check_at = 0 WHERE row_id = ?`).run(ms, rowId)
const notInCatalog = { status: 404, body: { detail: { error: 'catalog_not_found', message: 'not found' } },
  tregError: true }
const checks = () => sent.filter(s => s.path.includes('job.status')).length

await ok('a rerun takes over a finished job past its time limit: its results, no new job', async () => {
  const rowId = addRow(0, 5)
  await pass(newRun())
  const old = jobOf(rowId)
  back(rowId, DAY + 3600_000)
  treg.asyncPolls = 0
  sent.length = 0
  const run = newRun()
  await untilDone(run)
  assert.equal(starts(), 0, 'no new job')
  const [job, ...more] = jobsOf(rowId)
  assert.equal(more.length, 0)
  assert.deepEqual([job.id, job.state, job.run_id], [old.id, 'delivered', run.id])
  assert.match(cell(rowId).Maps, /5 rows/)
  reset()
})

// The first job's run (started) and a later run: the later run's first pass.
async function rerunPastLimit(cfg = config): Promise<{ rowId: string; old: JobRow; run: HTTPRunRow }> {
  const rowId = cfg === config ? addRow(0, 5) : addRow(0, 1, 'late@acme.example')
  await pass(newRun(cfg), cfg)
  const old = jobOf(rowId)
  back(rowId, DAY + 3600_000)
  sent.length = 0
  return { rowId, old, run: newRun(cfg) }
}
// After the visit that ended the old job: it expired, a new one started under a new key, then the row fills.
async function newJobInSameVisit(rowId: string, old: JobRow, run: HTTPRunRow, cfg = config): Promise<void> {
  const [first, second, ...more] = jobsOf(rowId)
  assert.equal(more.length, 0)
  assert.deepEqual([first.id, first.outcome, first.run_id], [old.id, 'expired', run.id])
  assert.equal(second.state, 'running', 'started in the same visit')
  assert.notEqual(second.idempotency_key, first.idempotency_key, 'a new key')
  const tool = cfg === config ? 'job.start' : 'acme.people.email.verify'
  assert.equal(starts(tool), 1)
  assert.ok(!sent.some(s => s.key === first.idempotency_key), "the old start's key never sent again")
  treg.statusFails = false; treg.statusReply = null
  await untilDone(run, cfg)
  assert.equal(starts(tool), 1, 'one new job')
  assert.equal(jobOf(rowId).state, 'delivered')
}

await ok("a rerun asks first: a job still going past its time limit ends as expired, a new one starts", async () => {
  const { rowId, old, run } = await rerunPastLimit()
  jobs.get(old.job_id)!.polls = -99
  due(); await pass(run)
  await newJobInSameVisit(rowId, old, run)
  assert.match(cell(rowId).Maps, /5 rows/)
  reset()
})

await ok("a rerun asks first: treg can't find a job past its time limit, so a new one starts", async () => {
  const { rowId, old, run } = await rerunPastLimit(inlineConfig)
  treg.statusReply = notInCatalog
  due(); await pass(run, inlineConfig)
  await newJobInSameVisit(rowId, old, run, inlineConfig)
  assert.ok(cell(rowId).Email, 'filled')
  reset()
})

await ok('a rerun asks first: the most unreadable checks past its time limit, then one new job', async () => {
  const { rowId, old, run } = await rerunPastLimit()
  treg.statusFails = true
  for (let i = 1; i < ENRICH_ASYNC_MAX_POLL_ERRORS; i++) {
    due(); await pass(run)
    assert.deepEqual([jobsOf(rowId).length, jobOf(rowId).state], [1, 'running'], `not after ${i}`)
  }
  due(); await pass(run)
  await newJobInSameVisit(rowId, old, run)
  reset()
})

await ok('past its time limit, a check with no readable answer waits until the next is due: never back to back',
  async () => {
    const { rowId, run } = await rerunPastLimit()
    treg.statusFails = true
    due(); assert.ok(await pass(run), 'waits')
    assert.equal(checks(), 1)
    for (let i = 0; i < ENRICH_ASYNC_MAX_POLL_ERRORS; i++) assert.ok(await pass(run), 'still waits')
    assert.equal(checks(), 1, 'not asked again before the next check is due')
    assert.deepEqual([jobsOf(rowId).length, jobOf(rowId).state], [1, 'running'])
    reset()
  })

await ok('at a limit, a job treg gave up ends and no new job starts: the run pauses, the row waits', async () => {
  const { rowId, old, run } = await rerunPastLimit()
  jobs.get(old.job_id)!.polls = -99
  setDailyLimitMicro(uid, spentToday())
  try {
    for (let i = 0; i < 4; i++) { due(); if (await pass(run) === undefined) break }
    assert.equal(starts(), 0, 'no paid start past the limit')
    assert.deepEqual(jobsOf(rowId).map(j => j.outcome), ['expired'])
    assert.deepEqual(runStatus(run.id), { status: 'paused', pause_reason: 'daily_limit' })
    assert.equal(cell(rowId).Maps, PLACEHOLDER, 'left for the resume')
  } finally { setDailyLimitMicro(uid, null) }
  reset()
})

await ok("after an expiry, the request's other job still to deliver is taken over before any start", async () => {
  const { rowId, old, run } = await rerunPastLimit()
  // The first job finished but was never added (its run stopped first); a later one of the same request is still
  // going past the time limit.
  jobs.get(old.job_id)!.status = 'completed'
  db.prepare("UPDATE enrichment_async_jobs SET state = 'done', outcome = 'success', ended_at = ? WHERE id = ?")
    .run(Date.now(), old.id)
  const later = { ...(db.prepare('SELECT * FROM enrichment_async_jobs WHERE id = ?').get(old.id) as JobRow),
    id: crypto.randomUUID(), job_id: crypto.randomUUID(), state: 'running', outcome: null, ended_at: null }
  Object.assign(later, { idempotency_key: `${old.idempotency_key}-later`, started_at: later.started_at + 1000 })
  jobs.set(later.job_id, { ...jobs.get(old.job_id)!, id: later.job_id, polls: -99, status: 'running' })
  const keys = Object.keys(later)
  db.prepare(`INSERT INTO enrichment_async_jobs (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`)
    .run(...keys.map(k => (later as Record<string, unknown>)[k]))
  await untilDone(run)
  assert.equal(starts(), 0, 'no new job')
  const byId = new Map(jobsOf(rowId).map(j => [j.id, j]))
  assert.deepEqual([byId.get(later.id)?.outcome, byId.get(old.id)?.state, byId.size], ['expired', 'delivered', 2])
  assert.match(cell(rowId).Maps, /5 rows/)
  reset()
})

finish('enrich-async-rerun')
