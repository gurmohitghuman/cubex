// Over 200 lines: one stand-in and one run builder behind every case.
// A waterfall's run limit counts all its AI steps may cost, through the real run loop (processWaterfallRun) against
// a stand-in for OpenRouter on 127.0.0.1:
//   - what the user's own provider key was billed, not only OpenRouter's fee (its status and today's auto-run too);
//   - a call cut off before its answer came back, at its most, also after a restart, which counts only the calls
//     really out (a row in another step costs nothing more);
//   - the AI part an earlier worker of the run still holds;
//   - an auto-run batch only cut-off calls stopped puts its rows back without pausing the column.
import assert from 'node:assert/strict'
import { v4 as uuid } from 'uuid'
import { PRICED, sleep, startStandIn, world } from './ai-spend-kit'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }
const api = await startStandIn()
const { db, uid, sheetOf, ok, done, PLACEHOLDER } = await world()
const { parseWaterfallInput } = await import('../../server/src/lib/waterfall/input')
const { buildWaterfall } = await import('../../server/src/services/waterfall-build')
const { processWaterfallRun } = await import('../../server/src/services/waterfall-runner')
const { waterfallColumnSpend, waterfallRunStatus } = await import('../../server/src/services/waterfall-status')
const { aiCallOut, aiCallSettled, saveAiCalls, waterfallSpend } =
  await import('../../server/src/services/waterfall-ai-out')
const { resumeWaterfallRun } = await import('../../server/src/services/waterfall-agent-control')
const { getHttpRunSummary } = await import('../../server/src/services/run-status')
const { setRunHold } = await import('../../server/src/services/enrich-holds')
const { parseRunControl } = await import('../../server/src/services/run-controls-target')
const { parseWaterfallRerun } = await import('../../server/src/services/waterfall-rerun')
const { keyScope } = await import('../../server/src/services/enrich-step')
const { keepAnswer } = await import('../../server/src/services/waterfall-journal')
const { answerKey, settingsKey, stepReads } = await import('../../server/src/lib/waterfall/keys')
const Database = (await import('better-sqlite3')).default
const { usageToday } = await import('../../server/src/services/autorun-entry')
const { utcDay } = await import('../../server/src/lib/clock')
const { resetOrphanedRuns } = await import('../../server/src/lib/orphan-runs')
api.delayMs = 5

const input = parseWaterfallInput({ columnName: 'Answer', resultType: 'text',
  inputs: [{ key: 'name', label: 'Name', source: { column: 'name' } }],
  steps: [{ choices: { kind: 'ai', prompt: 'About /name', model: PRICED, webSearch: false } }] })
assert.ok('ok' in input, JSON.stringify(input))
const built = await buildWaterfall(input.ok, { userId: uid, sheetId: uuid(), columns: ['name'],
  sample: [{ name: 'N0' }], rowsUpperBound: 10 })
assert.ok('ok' in built, JSON.stringify(built))
const { block, inputMap } = built.ok
const cap = block.maxCostPerRowUsd, capMicro = Math.round(cap * 1e6)
assert.ok(cap > 0.005 && cap < 0.05, `one call's most: ${cap}`)

// A running waterfall run of `rows` waiting rows, `out` at once, stopping at `limit`.
function runOf(rows: number, out: number, limit: number, autorunId: string | null = null, sid = sheetOf(rows),
  limitDefaulted?: true) {
  const id = uuid()
  db.prepare('UPDATE sheets SET column_order = ? WHERE id = ?').run(JSON.stringify(['name', 'Answer']), sid)
  db.prepare(`UPDATE rows SET data = json_set(data, '$.Answer', ?) WHERE sheet_id = ?`).run(PLACEHOLDER, sid)
  const config = {
    requestConfig: { method: 'GET', url: 'https://example.invalid/', headers: {}, body: JSON.stringify(inputMap) },
    responseMapping: [], batchSize: out, waterfall: { ...block, spendLimitUsd: limit, limitDefaulted },
  }
  db.prepare(`INSERT INTO http_runs (id, sheet_id, user_id, config, status, master_column_name, total_rows,
      worker_generation, autorun_id, autorun_day) VALUES (?,?,?,?,'running','Answer',?,1,?,?)`)
    .run(id, sid, uid, JSON.stringify(config), rows, autorunId, autorunId ? utcDay() : null)
  return { id, sid }
}
type Run = { status: string; pause_reason: string | null; error_message: string | null; ai_cut_off_micro: number }
const row = (id: string) => db.prepare('SELECT * FROM http_runs WHERE id = ?').get(id) as Run
const go = (id: string, targets: number[] | null = null) => {
  const r = row(id) as never as { config: string; worker_generation: number }
  return processWaterfallRun(r as never, JSON.parse(r.config), r.worker_generation, targets)
}
const outMicro = (id: string) => db.prepare('SELECT SUM(ai_out_micro) FROM enrich_holds WHERE run_id = ?').pluck()
  .get(id) as number | null
const waitingRows = (sid: string) => db.prepare(`SELECT COUNT(*) FROM rows WHERE sheet_id = ?
  AND json_extract(data, '$.Answer') = ?`).pluck().get(sid, PLACEHOLDER) as number
async function until(what: string, f: () => boolean) {
  for (let i = 0; i < 200; i++) { if (f()) return; await sleep(10) }
  throw new Error(`never: ${what}`)
}

await ok("what the user's own provider key is billed counts: the run pauses at its limit, and says so", async () => {
  api.costUsd = 0
  api.usage = () => ({ is_byok: true, cost_details: { upstream_inference_cost: 0.004 } })
  const limit = cap + 0.0165   // a 6th row's most no longer fits once 5 cost $0.004 each
  const { id, sid } = runOf(10, 1, limit)
  api.calls = 0
  await go(id)
  assert.equal(api.calls, 5)
  assert.deepEqual([row(id).status, row(id).pause_reason], ['paused', 'spend_limit'])
  assert.equal(waitingRows(sid), 5)
  const s = waterfallRunStatus(uid, id)!
  assert.deepEqual(s.spent, { treg_usd: 0, ai_usd: 0.02, total_usd: 0.02 })
  assert.match(row(id).error_message ?? '', /\(\$0\.02 spent\)\.$/)
  assert.equal(s.steps[0].cost_usd, 0.02, "the step's cost adds up to it")
  assert.equal(waterfallColumnSpend(sid, uid, ['Answer']).Answer.spentUsd, 0.02, "so does the column's")
  // A resume needs room for one more row: a lower limit is refused and changes nothing.
  const least = Math.ceil((0.02 + cap) * 1e6 - 1e-6) / 1e6
  const view = getHttpRunSummary(id, uid)!
  assert.deepEqual([view.resume_least_usd, view.waterfall?.max_per_row_usd], [least, cap])
  const low = await resumeWaterfallRun(id, uid, least - 0.0001, true)
  assert.ok('fail' in low && low.message.includes(`needs at least $${least}`), JSON.stringify(low))
  assert.deepEqual([row(id).status, waterfallRunStatus(uid, id)!.run_limit_usd], ['paused', limit])
  assert.ok(!('fail' in await resumeWaterfallRun(id, uid, least, true)))
  assert.deepEqual([row(id).status, waterfallRunStatus(uid, id)!.run_limit_usd], ['pending', least])
})

await ok('a call cut off before its answer counts at its most, and the pause says why', async () => {
  api.usage = () => ({}); api.costUsd = 0.001
  api.answer = n => (n === 1 ? 'cut' : 'ok')
  const { id } = runOf(4, 1, cap * 2)
  api.calls = 0
  await go(id)
  assert.equal(row(id).ai_cut_off_micro, capMicro)
  // The first took half the limit, the second row still fits, a third doesn't.
  assert.equal(api.calls, 2)
  assert.equal(row(id).pause_reason, 'spend_limit')
  assert.match(row(id).error_message ?? '', /cut off before their answer came back may still be billed/)
  assert.ok(Math.abs((waterfallRunStatus(uid, id)!.spent.cut_off_usd ?? 0) - cap) < 1e-6)
  assert.equal(outMicro(id), null, 'no mark outlives the run')
})

await ok('a call OpenRouter refused, or that answered, leaves nothing counted', async () => {
  api.answer = n => (n === 1 ? { status: 500, message: 'Provider error' } : 'ok')
  const { id } = runOf(2, 1, 1)
  api.calls = 0
  await go(id)
  assert.equal(row(id).ai_cut_off_micro, 0)
  assert.equal(waterfallRunStatus(uid, id)!.spent.cut_off_usd, undefined)
})

await ok('a restart counts the calls really out, once; a row busy in another step counts nothing', async () => {
  let answer: () => void = () => {}
  const held = new Promise<void>(resolve => { answer = resolve })
  api.answer = () => held
  const { id } = runOf(3, 2, 1)
  const idle = runOf(1, 1, 1)
  db.prepare(`INSERT INTO enrich_holds (run_id, worker_generation, user_id, hold_micro, ai_hold_micro)
    VALUES (?, 1, ?, 1000, ?)`).run(idle.id, uid, capMicro)
  api.calls = 0
  const going = go(id)
  try {
    await until('both calls out', () => api.calls === 2)
    assert.equal(outMicro(id), capMicro * 2)
    // A third row of this run, busy in another step: it holds its AI part, with no AI call out.
    db.prepare('UPDATE enrich_holds SET ai_hold_micro = ai_hold_micro + ? WHERE run_id = ?').run(capMicro, id)
    resetOrphanedRuns()
    assert.equal(row(id).ai_cut_off_micro, capMicro * 2)
    assert.equal(row(idle.id).ai_cut_off_micro, 0)
    assert.equal(db.prepare('SELECT COUNT(*) FROM enrich_holds').pluck().get(), 0)
    resetOrphanedRuns()
    assert.equal(row(id).ai_cut_off_micro, capMicro * 2, 'a second restart adds nothing')
  } finally {
    api.answer = () => 'ok'
    answer()
    await going
  }
})

await ok('the AI part an earlier worker still holds takes room: rows wait for it, then go', async () => {
  const { id } = runOf(1, 1, cap * 1.5)
  db.prepare(`INSERT INTO enrich_holds (run_id, worker_generation, user_id, hold_micro, ai_hold_micro)
    VALUES (?, 0, ?, 0, ?)`).run(id, uid, capMicro)
  api.calls = 0
  const going = go(id)
  await sleep(300)
  const early = api.calls
  db.prepare('DELETE FROM enrich_holds WHERE run_id = ? AND worker_generation = 0').run(id)
  await going
  assert.deepEqual([early, api.calls], [0, 1], 'the row waits, then goes')
  assert.equal(row(id).pause_reason, null)
})

await ok('an auto-run batch stopped only by cut-off calls puts its rows back and leaves the column on', async () => {
  const sid = sheetOf(3), entry = uuid()
  db.prepare(`INSERT INTO autorun_columns (id, user_id, sheet_id, status_column, kind, daily_cap_micro)
    VALUES (?,?,?,'Answer','waterfall',1000000)`).run(entry, uid, sid)
  const paused = () => db.prepare('SELECT paused_reason FROM autorun_columns WHERE id = ?').pluck().get(entry)
  const queued = () => db.prepare('SELECT COUNT(*) FROM autorun_pending WHERE autorun_id = ?').pluck().get(entry)
  const batch = runOf(3, 1, cap * 1.5, entry, sid)
  api.answer = n => (n === 1 ? 'cut' : 'ok')
  api.calls = 0
  await go(batch.id, [0, 1, 2])
  assert.deepEqual([row(batch.id).status, paused(), queued()], ['cancelled', null, 2])
  assert.ok(Math.abs(usageToday(entry).aiUsd - cap) < 1e-6, "today's room counts it")
  db.prepare('UPDATE http_runs SET ai_provider_cost_usd = 0.5 WHERE id = ?').run(batch.id)
  assert.ok(Math.abs(usageToday(entry).aiUsd - cap - 0.5) < 1e-6, "and the user's own provider key's bill")
  db.prepare('UPDATE http_runs SET ai_provider_cost_usd = 0 WHERE id = ?').run(batch.id)
  // Billed up to its limit, the column pauses as before.
  api.answer = () => 'ok'; api.costUsd = cap
  const next = runOf(3, 1, cap * 1.5, entry, sid)
  await go(next.id, [0, 1, 2])
  assert.deepEqual([row(next.id).status, paused()], ['cancelled', 'column_cap'])
})

await ok("a limit nobody set (rows x a row's most) isn't used up by cut-off calls; one set on resume is", async () => {
  assert.equal(block.limitDefaulted, true, 'the build says so')
  const own = await buildWaterfall({ ...input.ok, spendLimitUsd: 1 }, { userId: uid, sheetId: uuid(),
    columns: ['name'], sample: [{ name: 'N0' }], rowsUpperBound: 10 })
  assert.ok('ok' in own && own.ok.block.limitDefaulted === undefined && own.ok.block.spendLimitUsd === 1)
  // A column menu's confirm sends back the default it quoted, saying so: still nobody's own limit.
  const quoted = await buildWaterfall({ ...input.ok, spendLimitUsd: 1, limitIsQuote: true }, { userId: uid,
    sheetId: uuid(), columns: ['name'], sample: [{ name: 'N0' }], rowsUpperBound: 10 })
  assert.ok('ok' in quoted && quoted.ok.block.limitDefaulted === true && quoted.ok.block.spendLimitUsd === 1)
  const menu = parseRunControl({ column: 'Answer', rows: 'all', spendLimitUsd: 1, limitIsQuote: true })
  const again = parseWaterfallRerun({ column: 'Answer', status: 'any', spendLimitUsd: 1, limitIsQuote: true })
  assert.ok('ok' in menu && menu.ok.limitIsQuote && 'ok' in again && again.ok.limitIsQuote)
  api.answer = () => 'ok'; api.costUsd = 0.001
  // As a restart leaves a small run whose every row was out: its cut-off calls fill the limit.
  const { id, sid } = runOf(3, 3, cap * 3, null, undefined, true)
  db.prepare('UPDATE http_runs SET ai_cut_off_micro = ? WHERE id = ?').run(capMicro * 3, id)
  await go(id)
  assert.deepEqual([row(id).pause_reason, waitingRows(sid)], [null, 0])
  db.prepare("UPDATE http_runs SET status = 'paused' WHERE id = ?").run(id)
  assert.ok(!('fail' in await resumeWaterfallRun(id, uid, 1, true)))
  assert.equal(JSON.parse((row(id) as never as { config: string }).config).waterfall.limitDefaulted, undefined)
})

await ok('a cut-off call whose write is refused still counts, and is written with the next one', async () => {
  const { id } = runOf(1, 1, 1)
  const run = { id, user_id: uid }
  db.transaction(() => setRunHold(id, uid, 1, 0, capMicro)).immediate()
  assert.ok(aiCallOut(run, 1, capMicro))
  const other = new Database(process.env.DB_PATH!)
  db.pragma('busy_timeout = 50')
  other.exec('BEGIN IMMEDIATE')
  aiCallSettled(run, 1, capMicro, capMicro)
  assert.deepEqual([row(id).ai_cut_off_micro, outMicro(id)], [0, capMicro], 'refused')
  assert.equal(waterfallSpend(id, uid, 1).cutOffUsd, capMicro / 1e6, 'this worker counts it all the same')
  other.exec('COMMIT')
  other.close()
  db.pragma('busy_timeout = 5000')
  saveAiCalls(run, 1)
  saveAiCalls(run, 1)
  assert.deepEqual([row(id).ai_cut_off_micro, outMicro(id)], [capMicro, 0], 'written once')
})

await ok('a worker that died with a call out: its call counts once its hold no longer does', async () => {
  const { id } = runOf(1, 1, 1), next = runOf(1, 1, 1).id
  db.prepare(`INSERT INTO enrich_holds (run_id, worker_generation, user_id, hold_micro, ai_hold_micro, ai_out_micro)
    VALUES (?, 1, ?, 0, ?, ?)`).run(id, uid, capMicro, capMicro)
  db.transaction(() => setRunHold(next, uid, 1, 0, 1)).immediate()
  assert.equal(row(id).ai_cut_off_micro, 0, 'still running: its hold counts')
  db.prepare("UPDATE http_runs SET status = 'paused', updated_at = datetime('now', '-1 hour') WHERE id = ?").run(id)
  db.transaction(() => setRunHold(next, uid, 1, 0, 1)).immediate()
  db.transaction(() => setRunHold(next, uid, 1, 0, 1)).immediate()
  assert.deepEqual([row(id).ai_cut_off_micro, outMicro(id)], [capMicro, null])
})

await ok('an answer an earlier batch paid for on their own provider key is replayed at $0', async () => {
  const sid = sheetOf(1), entry = uuid()
  db.prepare(`INSERT INTO autorun_columns (id, user_id, sheet_id, status_column, kind, daily_cap_micro)
    VALUES (?,?,?,'Answer','waterfall',1000000)`).run(entry, uid, sid)
  const rowRef = db.prepare('SELECT id FROM rows WHERE sheet_id = ?').pluck().get(sid) as string
  const first = runOf(1, 1, 1, entry, sid).id, next = runOf(1, 1, 1, entry, sid).id
  const step = block.steps[0]
  keepAnswer({ userId: uid, rowRef, scope: keyScope({ runId: first, autorunId: entry } as never, 0, rowRef).scope,
    stepKey: answerKey(settingsKey(block, step), stepReads(step, ['name']), { name: 'N0' }) }, first,
  { outcome: 'answered', value: 'Paid for', costUsd: 0.001, aiProviderUsd: 0.004 }, { ai: true, keep: true })
  api.calls = 0
  await go(next, [0])
  const cost = db.prepare('SELECT cost_usd FROM http_results WHERE run_id = ?').pluck().get(next)
  assert.deepEqual([api.calls, cost, waterfallRunStatus(uid, next)!.steps[0].cost_usd], [0, 0, 0])
})

await ok('a call reset late may have been billed: it is not sent again, and counts at its most', async () => {
  const { id } = runOf(1, 1, 1)
  api.answer = () => sleep(2_300).then(() => 'reset' as const)
  api.calls = 0
  await go(id)
  assert.deepEqual([api.calls, row(id).ai_cut_off_micro], [1, capMicro])
})

api.close()
done()
