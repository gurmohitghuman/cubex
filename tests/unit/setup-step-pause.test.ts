// A setup or column run whose step's run paused itself, and the least a ceiling needs to start
// (services/setup-runner.ts, setup-step-state.ts, setup-ceiling.ts), on a migrated throwaway DB:
//   - a step's run that paused itself (at its spend limit, today's limit…) pauses the setup with its words, and the
//     other runs of its layer with it; a run a person paused keeps the setup running;
//   - resuming is refused while a step's run (AI, enrichment or waterfall) is at its spend limit, saying what to do:
//     a setup is used again, a column run run again, a call called again;
//   - an enrichment step's one row is its max per row, not its high end over rows that reuse found answers;
//   - steps side by side share the ceiling by their estimates, so it must hold one row of each in its share;
//   - a step that pays nothing here starts with a millionth of a dollar, also beside a step that took the rest.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import assert from 'node:assert/strict'
import { v4 as uuid } from 'uuid'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }

// OpenRouter's model list, which a resume reads first: the steps' model is listed.
const server = http.createServer((req, res) => {
  req.resume()
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ id: 'test/priced', name: 'p',
      pricing: { prompt: '0.00001', completion: '0.00003' } }] }))
  })
})
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`

const { db } = await import('../../server/src/lib/db')
const { runMigrations } = await import('../../server/src/db/migrate')
const { insertSetupRun, loadSetupRun, saveSteps } = await import('../../server/src/services/setup-run-store')
const { advanceSetupRun } = await import('../../server/src/services/setup-runner')
const { controlSetupRun } = await import('../../server/src/services/setup-run-control')
const { minStartOf, setupCeilingOf, stepGate } = await import('../../server/src/services/setup-ceiling')
const { ceilingProblem } = await import('../../server/src/lib/cost-ceiling')
type Spec = import('../../server/src/lib/setups/spec').SetupSpec
type Step = import('../../server/src/services/setup-run-store').StepRecord
runMigrations()
console.warn = () => {}

const ok = (label: string) => console.log('ok  ', label)
const uid = uuid(), tid = uuid(), sid = uuid()
db.prepare('INSERT INTO users (id,password_hash) VALUES (?,?)').run(uid, 'x')
db.prepare('INSERT INTO tables (id,user_id,name) VALUES (?,?,?)').run(tid, uid, 'T')
db.prepare('INSERT INTO sheets (id,table_id,user_id,name,column_order) VALUES (?,?,?,?,?)')
  .run(sid, tid, uid, 'People', JSON.stringify(['Name']))

const ai = (name: string) => ({
  kind: 'ai' as const, name, prompt: 'Describe /Name', systemPrompt: null, model: 'test/priced', temperature: 0.7,
  maxChars: null, concurrency: null, webSearch: false, webFetch: false, search: null, outputColumns: null, runIf: null,
})
const spec: Spec = { v: 1, inputs: ['Name'], keys: [], steps: [ai('A'), ai('B')] }
const record = (extra: object = {}) => insertSetupRun({ userId: uid, sheetId: sid, setupId: null, setupName: 'Two',
  plan: { spec, layers: [0, 0], ...extra }, targetRowIds: null, allowSecrets: true, autoRun: false })
const aiRun = (status: string, limit: number | null, reason: string | null = null, message: string | null = null) => {
  const id = uuid()
  db.prepare(`INSERT INTO ai_runs (id, sheet_id, user_id, column_name, prompt, model, status, spend_limit_usd,
    pause_reason, error_message) VALUES (?,?,?,'A (Output)','p','test/priced',?,?,?,?)`)
    .run(id, sid, uid, status, limit, reason, message)
  return id
}
const enrichRun = (limit: number) => {
  const id = uuid()
  db.prepare(`INSERT INTO http_runs (id, sheet_id, user_id, master_column_name, status, pause_reason, config)
    VALUES (?,?,?,'B','paused','spend_limit',?)`)
    .run(id, sid, uid, JSON.stringify({ enrichment: { spendLimitUsd: limit } }))
  return id
}
const status = (table: string, id: string) =>
  db.prepare(`SELECT status FROM ${table} WHERE id = ?`).pluck().get(id) as string
const running = (runId: string): Step => ({ state: 'running', kind: 'ai', runId })

// --- A step's run that paused itself pauses the setup --------------------------------------------------------------
const a = aiRun('running', null)
const b = aiRun('paused', 0.12, 'spend_limit', 'The run reached its $0.12 spend limit.')
const id = record()
saveSteps(id, [running(a), running(b)])
await advanceSetupRun(id)
let r = loadSetupRun(id)!
assert.equal(r.status, 'paused')
assert.equal(r.error_message, '"B (Output)" paused at its $0.12 spend limit. Stop the setup, then use it again with a '
  + 'higher max_cost_usd: it carries on where it stopped, and the new ceiling counts only what it spends from then on.')
assert.equal(status('ai_runs', a), 'paused', 'the other run of its layer pauses with it')
const resumed = await controlSetupRun(uid, id, 'resume', true)
assert.ok('fail' in resumed && resumed.fail === 'conflict', JSON.stringify(resumed))
assert.match(resumed.message, /^"B \(Output\)" paused at its \$0\.12 spend limit, and resuming the setup can't raise /)
ok('a step paused at its spend limit pauses the setup (and its layer) saying what to do; a resume is refused')

const failing = aiRun('paused', null, 'provider_errors', 'The provider failed row after row. Resume it to try again.')
const otherId = record()
saveSteps(otherId, [running(aiRun('completed', null)), running(failing)])
await advanceSetupRun(otherId)
r = loadSetupRun(otherId)!
assert.equal(r.status, 'paused')
assert.equal(r.error_message, '"B (Output)" paused: The provider failed row after row. Resume it to try again.')
const byHand = record()
saveSteps(byHand, [running(aiRun('paused', null)), running(aiRun('running', null))])
await advanceSetupRun(byHand)
assert.equal(loadSetupRun(byHand)!.status, 'running', 'a run a person paused keeps the setup running')
ok("a run paused for another reason pauses it with the run's words; one paused by hand doesn't")

// --- What to do, for a setup's enrichment step, a column run and a call ---------------------------------------------
const enrich = record()
saveSteps(enrich, [{ state: 'done' }, { state: 'running', kind: 'http', runId: enrichRun(0.2) }])
db.prepare("UPDATE setup_runs SET status = 'paused' WHERE id = ?").run(enrich)
const refused = await controlSetupRun(uid, enrich, 'resume', true)
assert.ok('fail' in refused)
assert.match(refused.message, /^"B \(Output\)" paused at its \$0\.20 spend limit, and resuming the setup can't/)

const columnRun = record({ columns: { mode: 'empty', where: null, steps: [
  { column: 'A (Output)', kind: 'ai', writes: ['A (Output)'], between: [] },
  { column: 'B', kind: 'enrichment', writes: ['B'], between: [] },
] } })
saveSteps(columnRun, [{ state: 'done' }, { state: 'running', kind: 'http', runId: enrichRun(0.2) }])
db.prepare("UPDATE setup_runs SET status = 'paused' WHERE id = ?").run(columnRun)
const col = await controlSetupRun(uid, columnRun, 'resume', true)
assert.ok('fail' in col)
assert.equal(col.message, '"B" paused at its $0.20 spend limit, and resuming can\'t raise it. Stop it, then run the '
  + 'columns again with a higher max_cost_usd (mode "empty" takes the rows it didn\'t fill): the new ceiling counts '
  + 'only what it spends from then on.')

const call = record()
db.prepare('INSERT INTO setup_calls (id, user_id, table_id, sheet_id, items) VALUES (?,?,?,?,3)')
  .run(call, uid, tid, sid)
saveSteps(call, [{ state: 'done' }, running(aiRun('paused', 0.05, 'spend_limit'))])
db.prepare("UPDATE setup_runs SET status = 'paused' WHERE id = ?").run(call)
const called = await controlSetupRun(uid, call, 'resume', true)
assert.ok('fail' in called)
assert.match(called.message, /Stop it \(get_run \(action setup\) then gives what it did\), and call again with a /)
ok('at an enrichment\'s spend limit too; a column run is run again, a call called again')

// --- The least a ceiling needs to start -----------------------------------------------------------------------------
// An enrichment step of 10 rows, 8 of them reusing a found answer: priced on 2 at its $0.05 max per row.
const reuse = { rows: 10, high_usd: 0.1, row_most_usd: null, max_per_row_usd: 0.05, layer: 1 }
assert.deepEqual(minStartOf([reuse]), { usd: 0.05, shared: 1 })
assert.deepEqual(setupCeilingOf({ rows: 10, low_usd: 0, high_usd: 0.1, row_most_usd: 0, unpriced: [],
  steps: [reuse] } as never, { maxCostUsd: 0.02, allowUnpriced: false }).rowStartUsd, [0.05])
// Side by side: X ($0.01 a row) and Y ($0.50 a row) start first, so the least is one row of each; Z waits for them.
const x = { rows: 100, high_usd: 1, row_most_usd: 0.01, layer: 1 }
const y = { rows: 10, high_usd: 5, row_most_usd: 0.5, layer: 1 }
const later = { rows: 10, high_usd: 9, row_most_usd: 3, layer: 2 }
const least = minStartOf([x, y, later])
assert.deepEqual(least, { usd: 0.51, shared: 2 })
const figures = { highUsd: 15, unpriced: [], minStartUsd: least.usd, minStartShared: least.shared }
assert.equal(ceilingProblem(figures, { maxCostUsd: 0.4, allowUnpriced: false }), 'The 2 columns it runs first need '
  + 'room for one row each, up to $0.51 together, more than the $0.40 ceiling (max_cost_usd), so they couldn\'t all '
  + 'start. Raise max_cost_usd to at least $0.51.')
assert.equal(ceilingProblem(figures, { maxCostUsd: 0.51, allowUnpriced: false }), null)
ok("an enrichment's one row is its max per row; side by side, the least is one row of each")

// The gate agrees: each gets one row first and shares the rest by its worst case. At the least, exactly one row each;
// at $0.61, X gets $0.01 + $0.10 * 1.01 / 6.51 and Y the rest; under the least, neither starts.
const sharedAt = (max: number) => loadSetupRun(insertSetupRun({ userId: uid, sheetId: sid, setupId: null,
  setupName: 'Two', targetRowIds: null, plan: { spec, layers: [0, 0], ceiling: { maxCostUsd: max,
    allowUnpriced: false, highUsd: [1, 5], rowMostUsd: [0.01, 0.5], rowStartUsd: [0.01, 0.5] } }, allowSecrets: true,
  autoRun: false }))!
const waiting = (): Step[] => [{ state: 'waiting' }, { state: 'waiting' }]
const both = (max: number) => {
  const r = sharedAt(max)
  const first = stepGate(r, 0, waiting())
  if (!('limitUsd' in first)) return [first]
  const after = waiting()
  after[0] = running(aiRun('running', first.limitUsd))
  return [first, stepGate(r, 1, after)]
}
assert.deepEqual(both(0.51), [{ limitUsd: 0.01 }, { limitUsd: 0.5 }])
assert.deepEqual(both(0.61), [{ limitUsd: 0.025514 }, { limitUsd: 0.584486 }])
const under = both(0.5)[0]
assert.ok('refused' in under && under.refused.startsWith('the $0.50 ceiling (max_cost_usd) has $0.50 left, less than '
  + 'one row of each step starting now can cost (up to $0.51 together). Stop the setup'), JSON.stringify(under))
ok('at that least every step of the first layer starts with one row; under it, none does')

// --- A step that pays nothing here ----------------------------------------------------------------------------------
const zero = insertSetupRun({ userId: uid, sheetId: sid, setupId: null, setupName: 'Two', targetRowIds: null,
  plan: { spec, layers: [0, 0], ceiling: { maxCostUsd: 0.5, allowUnpriced: false, highUsd: [1, 0],
    rowMostUsd: [0, 0], rowStartUsd: [0.01, 0] } }, allowSecrets: true, autoRun: false })
assert.deepEqual(stepGate(loadSetupRun(zero)!, 1, waiting()), { limitUsd: 1e-6 })
const covered = insertSetupRun({ userId: uid, sheetId: sid, setupId: null, setupName: 'Two', targetRowIds: null,
  plan: { spec, layers: [0, 0], ceiling: { maxCostUsd: 2, allowUnpriced: false, highUsd: [1, 0],
    rowMostUsd: [0, 0], rowStartUsd: [0.01, 0] } }, allowSecrets: true, autoRun: false })
const took = waiting()
took[0] = running(aiRun('running', 2))
assert.deepEqual(stepGate(loadSetupRun(covered)!, 1, took), { limitUsd: 1e-6 })
assert.deepEqual(stepGate(loadSetupRun(covered)!, 1, waiting()), { limitUsd: 1 })
ok('a step that pays nothing starts with a millionth of a dollar, also beside one that took the rest')

server.close()
