// Tools that answer later (async) through a real enrichment run: a row starts a job and parks the run; a later
// pass (or another run of the same row: a restart, a rerun) picks the same job up with no second start; the
// finished job's settled charge corrects the ledger once; its CSV file comes through the outbound guard and is
// journaled in parts the drain adds; a failed job fails the row and gives the hold back; a limit stops new starts
// but keeps following started jobs (only rows with one, with the run's concurrency), a key removed meanwhile
// pauses on the key, and a check that reports a cost at the limit pauses on the limit.
// Over 200 lines: one run's path from start to its end, each case on the same kit; split, each file would rebuild it.
import assert from 'node:assert/strict'
import {
  addListItems, addRow, again, cell, config, db, dest, due, fileHits, finish, jobOf, newRun, ok, pass, PLACEHOLDER,
  reset, runStatus, saveTregToken, setDailyLimitMicro, sent, sid, spentToday, starts, treg, uid,
} from './enrich-async-kit'

await ok('a row starts one job, holds its price, and the run parks with the cell waiting', async () => {
  const rowId = addRow(0, 6)
  const run = newRun()
  const parked = await pass(run)
  assert.ok(parked && parked.parkMs > 0, 'the run parks')
  assert.equal(starts(), 1)
  const job = jobOf(rowId)
  assert.equal(job.state, 'running')
  assert.equal(job.reserved_micro, 11400, '6 leads at $0.0019')
  assert.equal(spentToday(), 11400, 'the daily counter counts the hold')
  assert.equal(cell(rowId).Maps, PLACEHOLDER)
  // Not due yet: nothing is asked.
  sent.length = 0
  const later = await pass(run)
  assert.ok(later && later.parkMs > 1000)
  assert.equal(sent.length, 0)
})

await ok('another run of the same row (a restart, a rerun) picks the same job up: no second start', async () => {
  const rowId = db.prepare('SELECT id FROM rows WHERE sheet_id = ? AND row_index = 0').pluck().get(sid) as string
  const run2 = newRun()
  due()
  sent.length = 0
  assert.ok(await pass(run2), 'still running: parks again')
  assert.equal(starts(), 0)
  assert.equal(sent.filter(s => s.path.endsWith('job.status')).length, 1)
  assert.equal(jobOf(rowId).run_id, run2.id, 'the new run follows it')
  // Finished: the settled charge, the file, journaled in parts.
  due()
  sent.length = 0
  assert.equal(await pass(run2), undefined, 'nothing left to wait for')
  const job = jobOf(rowId)
  assert.equal(job.state, 'delivered')
  assert.equal(job.settled_micro, 9500, '5 leads with an email')
  assert.equal(spentToday(), 9500, 'the correction moved the day back to the settled charge')
  const runSpent = db.prepare('SELECT spent_micro FROM http_runs WHERE id = ?').pluck()
  assert.equal(runSpent.get(job.start_run_id), 9500)
  const settle = db.prepare("SELECT cost_micro, original_cost_micro FROM enrichment_calls WHERE attempt = 's1'").all()
  assert.deepEqual(settle, [{ cost_micro: -1900, original_cost_micro: 11400 }])
  assert.equal(fileHits.length, 1)
  assert.equal(fileHits[0].auth, undefined, 'no Authorization header to the file host')
  assert.equal(cell(rowId).Maps, '➕ Adding 5 rows…')
  const cost = db.prepare('SELECT cost_usd FROM http_results WHERE run_id = ?').pluck().get(run2.id)
  assert.equal(cost, 0, 'the run that picked the job up spent nothing on it')
  const parts = db.prepare(`SELECT id, item_count, wait_reason, part_total, async_job_id FROM enrichment_list_items
    WHERE source_row_id = ? ORDER BY created_at, rowid`).all(rowId) as
    Array<{ id: string; item_count: number; wait_reason: string | null; part_total: number; async_job_id: string }>
  assert.deepEqual(parts.map(p => p.item_count), [2, 2, 1])
  assert.ok(parts.every(p => p.wait_reason === null && p.part_total === 5 && p.async_job_id === job.id))
  const stored = db.prepare('SELECT response_data FROM http_results WHERE run_id = ?').pluck().get(run2.id) as string
  assert.ok(!stored.includes('secret'), 'signed links are cut from the stored answer')
  const kept = JSON.stringify(db.prepare('SELECT * FROM enrichment_async_jobs').all())
    + JSON.stringify(db.prepare('SELECT * FROM enrichment_calls').all())
  assert.ok(!kept.includes('member@example.com'), "nothing of treg's call record but its cost is kept")
  addListItems(parts[0].id)
  assert.equal(cell(rowId).Maps, '➕ Adding 5 rows…', 'still adding while parts are on their way')
  for (const p of parts.slice(1)) addListItems(p.id)
  const added = db.prepare('SELECT data FROM rows WHERE sheet_id = ? ORDER BY row_index').pluck().all(dest) as string[]
  assert.equal(added.length, 5)
  assert.deepEqual(JSON.parse(added[0]), { Name: 'Example Plumbing 1', Email: 'office@plumber1.example' })
  assert.equal(cell(rowId).Maps, '✅ 5 rows added')
})

await ok('a delivered job is never picked up again: a later run starts a new one', async () => {
  const rowId = db.prepare('SELECT id FROM rows WHERE sheet_id = ? AND row_index = 0').pluck().get(sid) as string
  again(rowId)
  sent.length = 0
  await pass(newRun())
  assert.equal(starts(), 1)
  reset()
})

await ok('a failed job fails the row in plain words and gives the hold back', async () => {
  treg.outcome = 'failed'
  const rowId = addRow(0, 3)
  const run = newRun()
  const before = spentToday()
  await pass(run)
  due(); await pass(run)
  due(); await pass(run)
  assert.match(cell(rowId).Maps, /^❌ .*job failed.*charges nothing/)
  assert.equal(jobOf(rowId).state, 'failed')
  assert.equal(spentToday(), before, 'the hold came back')
  reset()
})

await ok("a call record treg doesn't know keeps the hold as the cost and still adds the rows", async () => {
  treg.recordGone = true
  const rowId = addRow(0, 6)
  const run = newRun()
  const before = spentToday()
  await pass(run)
  due(); await pass(run)
  due(); await pass(run)
  assert.equal(jobOf(rowId).state, 'delivered')
  assert.equal(jobOf(rowId).settled_micro, 11400, 'settled at the hold: never asked again')
  assert.equal(spentToday() - before, 11400, 'the hold stays counted: the safe side')
  assert.equal(cell(rowId).Maps, '➕ Adding 5 rows…')
  reset()
})

await ok('a limit stops new starts, follows only the rows with a job, and pauses once none is left', async () => {
  const first = addRow(0, 5)
  const second = addRow(1, 5)
  // Inputs missing would be written for free row by row: at the limit only rows with a job are visited.
  const blank = addRow(2, 5, '')
  // Room for one row's most ($0.02 a row): the first starts, the second would pass the limit.
  setDailyLimitMicro(uid, spentToday() + 25_000)
  const run = newRun()
  assert.ok(await pass(run), 'one job started: the run parks instead of pausing')
  assert.equal(starts(), 1)
  assert.equal(jobOf(first).state, 'running')
  assert.equal(jobOf(second), undefined)
  // Over the limit, the started job is still checked (free) and delivered; the second row never starts.
  due(); await pass(run)
  due(); const last = await pass(run)
  assert.equal(jobOf(first).state, 'delivered')
  assert.equal(jobOf(second), undefined)
  assert.equal(starts(), 1)
  assert.equal(last, undefined)
  assert.equal(cell(blank).Maps, PLACEHOLDER, 'a row with no job is left for the resume')
  assert.deepEqual(runStatus(run.id), { status: 'paused', pause_reason: 'daily_limit' }, 'no job left: the limit')
  setDailyLimitMicro(uid, null)
  reset()
})

await ok("a limit that only stops a started row's re-hold lets the run finish once its job ends", async () => {
  const rowId = addRow(0, 5)
  // Room for one row's most: after the start, its own row asking for a hold again passes the limit.
  setDailyLimitMicro(uid, spentToday() + 25_000)
  const run = newRun()
  assert.ok(await pass(run))
  due(); await pass(run)
  due(); assert.equal(await pass(run), undefined)
  assert.equal(jobOf(rowId).state, 'delivered')
  assert.deepEqual(runStatus(run.id), { status: 'running', pause_reason: null }, 'done (finalize ends it), not paused')
  setDailyLimitMicro(uid, null)
  reset()
})

await ok('at the run limit, holds settled below their most make room: the run starts the next rows, never pauses',
  async () => {
  const rows = [0, 1, 2, 3].map(i => addRow(i, 5, `Plumber ${i}`))
  // Room for two holds of 5 leads; each job delivers 1 lead with an email, settling at 1900 of its 9500.
  const cfg = { ...config, enrichment: { ...config.enrichment, maxCostPerRowUsd: 0.0095, spendLimitUsd: 0.019 } }
  treg.rows = 1
  const run = newRun(cfg)
  let last: unknown = null
  for (let i = 0; i < 12 && last !== undefined; i++) {
    due(); last = await pass(run, cfg)
    assert.notEqual(runStatus(run.id).status, 'paused', `pass ${i + 1}`)
  }
  assert.equal(last, undefined, 'the run ended')
  assert.equal(starts(), 4, 'every row started once room came back')
  assert.ok(rows.every(id => jobOf(id).state === 'delivered'))
  reset()
})

await ok('at a limit with a job to follow, a removed treg key pauses on the key, not the limit', async () => {
  const rowId = addRow(0, 5)
  addRow(1, 5)
  setDailyLimitMicro(uid, spentToday() + 25_000)
  const run = newRun()
  assert.ok(await pass(run))
  db.prepare('UPDATE settings SET treg_token_encrypted = NULL WHERE user_id = ?').run(uid)
  due()
  await pass(run)
  assert.deepEqual(runStatus(run.id), { status: 'paused', pause_reason: 'no_key' })
  assert.equal(jobOf(rowId).state, 'running', 'the job is kept for the resume')
  saveTregToken(uid, 'treg_test_key')
  setDailyLimitMicro(uid, null)
  reset()
})

await ok("at a limit, a status check that reports a cost pauses the run there", async () => {
  const rowId = addRow(0, 5)
  addRow(1, 5)
  setDailyLimitMicro(uid, spentToday() + 25_000)
  const run = newRun()
  assert.ok(await pass(run))
  // treg starts billing checks: at the limit, following must not spend what no hold covers.
  treg.statusCost = 50
  due()
  await pass(run)
  assert.deepEqual(runStatus(run.id), { status: 'paused', pause_reason: 'daily_limit' })
  const checks = db.prepare("SELECT cost_micro FROM enrichment_calls WHERE run_id = ? AND attempt LIKE 'p%'").pluck()
  assert.deepEqual(checks.all(run.id), [50], 'recorded, and nothing after it')
  assert.equal(jobOf(rowId).state, 'running', 'the job is kept for the resume')
  assert.equal(cell(rowId).Maps, PLACEHOLDER)
  setDailyLimitMicro(uid, null)
  reset()
})

await ok("at the default limit (the rows' holds), started jobs are followed with the run's concurrency", async () => {
  const inner = globalThis.fetch
  let inflight = 0
  let most = 0
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const check = String(input).includes('job.status')
    if (check) { inflight++; most = Math.max(most, inflight) }
    try {
      if (check) await new Promise(resolve => setTimeout(resolve, 30))
      return await inner(input, init)
    } finally { if (check) inflight-- }
  }) as typeof fetch
  try {
    treg.asyncPolls = 3
    const cfg = { ...config, batchSize: 4,
      enrichment: { ...config.enrichment, maxCostPerRowUsd: 0.0095, spendLimitUsd: 8 * 0.0095 } }
    for (let i = 0; i < 8; i++) addRow(i, 5)
    const run = newRun(cfg)
    await pass(run, cfg)
    assert.equal(starts(), 8, 'every row started: the holds fill the limit')
    due()
    most = 0
    assert.ok(await pass(run, cfg))
    assert.equal(most, 4, 'four checks at once, as the run allows, not one row at a time')
  } finally {
    globalThis.fetch = inner
  }
  reset()
})

finish('enrich-async-run')
