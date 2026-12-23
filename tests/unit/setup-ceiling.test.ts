// Over 200 lines: one ceiling, checked at the call and at each step, on one stand-in and sheet.
// A setup's cost ceiling (apply_setup max_cost_usd): priced at the call
// (services/setup-apply.ts) and, once it runs, each spending step's limit as
// it starts (services/setup-ceiling.ts), on a migrated throwaway DB with
// OpenRouter's model list served by a stand-in:
//   - a free setup (clean and formula) passes a $0.01 ceiling;
//   - a ceiling under one row of its first AI step, or a step with no known
//     price and no allow_unpriced, is refused with the estimate: nothing is
//     created (no setup_runs record, no run, no column); estimate_only says so;
//   - a ceiling over one row but under the estimate (one row's most on top for
//     each AI step) isn't refused: its estimate notes it may pause;
//   - covering every step, each AI step starts with the ceiling less what the
//     steps started spent or may still spend, less what the steps not started
//     need (their high ends and an AI step's row most); one left no room is
//     refused with words;
//   - a step with no price starts once the priced ones beside it are done, on
//     what they left, and nothing is held for later ones (through the runner
//     too, below);
//   - under that, nothing is held for later layers, steps side by side share
//     what is left by their high ends, and a step starts while its share holds
//     one row of it;
//   - an earlier AI step's calls cut off before they answered count as spent.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import assert from 'node:assert/strict'
import { v4 as uuid } from 'uuid'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }

const server = http.createServer((req, res) => {
  req.resume()
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' })
    const pricing = { prompt: '0.00001', completion: '0.00003' }
    res.end(JSON.stringify({ data: [{ id: 'test/priced', name: 'p', pricing },
      { id: 'test/varies', name: 'v', pricing: { prompt: '-1', completion: '-1' } }] }))
  })
})
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`

const { db } = await import('../../server/src/lib/db')
const { runMigrations } = await import('../../server/src/db/migrate')
const { insertSetup } = await import('../../server/src/services/setup-library')
const { applySetup } = await import('../../server/src/services/setup-apply')
const { applyInputOf } = await import('../../server/src/services/setup-apply-input')
const { insertSetupRun, loadSetupRun } = await import('../../server/src/services/setup-run-store')
const { stepGate, setupCeilingOf } = await import('../../server/src/services/setup-ceiling')
type Spec = import('../../server/src/lib/setups/spec').SetupSpec
type Step = import('../../server/src/services/setup-run-store').StepRecord
runMigrations()
console.warn = () => {}

const ok = (label: string) => console.log('ok  ', label)
const uid = uuid(), tid = uuid()
db.prepare('INSERT INTO users (id,password_hash) VALUES (?,?)').run(uid, 'x')
db.prepare('INSERT INTO tables (id,user_id,name) VALUES (?,?,?)').run(tid, uid, 'T')
const sid = uuid()
db.prepare('INSERT INTO sheets (id,table_id,user_id,name,column_order) VALUES (?,?,?,?,?)')
  .run(sid, tid, uid, 'People', JSON.stringify(['Name']))
for (let i = 0; i < 5; i++) {
  db.prepare('INSERT INTO rows (id,sheet_id,user_id,row_index,data) VALUES (?,?,?,?,?)')
    .run(uuid(), sid, uid, i, JSON.stringify({ Name: `  Person ${i} ` }))
}
const count = (sql: string) => db.prepare(sql).pluck().get() as number
const columns = () => JSON.parse(db.prepare('SELECT column_order FROM sheets WHERE id = ?').pluck().get(sid) as string)

const ai = (name: string, model: string) => ({
  kind: 'ai' as const, name, prompt: 'Describe /name', systemPrompt: null, model, temperature: 0.7, maxChars: null,
  concurrency: null, webSearch: false, webFetch: false, search: null, outputColumns: null, runIf: null,
})
const free: Spec = { v: 1, inputs: ['Name'], keys: [], steps: [
  { kind: 'clean', name: 'Trimmed', source: 'Name', cleaner: 'trim', options: {}, autoRun: false },
  { kind: 'formula', name: 'Len', formula: '{{Trimmed}}.length', description: null, autoRun: false },
] }
const setupOf = (name: string, spec: Spec) => {
  const s = insertSetup(uid, name, null, spec)
  if (!('ok' in s)) throw new Error(JSON.stringify(s))
  return s.ok.id
}
const input = (b: Record<string, unknown>) => {
  const i = applyInputOf(b, 'v1')
  if ('fail' in i) throw new Error(i.message)
  return i
}
const apply = (setupId: string, b: Record<string, unknown>) =>
  applySetup(uid, sid, setupId, input(b), { hasSecretsScope: true })

// --- At the call ---------------------------------------------------------------------
assert.ok('fail' in applyInputOf({ max_cost_usd: 0 }, 'v1'))
assert.ok('fail' in applyInputOf({ maxCostUsd: 1, allowUnpriced: 'maybe' }, 'app'))
assert.deepEqual((applyInputOf({ maxCostUsd: 1, allowUnpriced: true }, 'app') as { maxCostUsd: number }).maxCostUsd, 1)
ok('max_cost_usd and allow_unpriced are read and checked (maxCostUsd and allowUnpriced from the app)')

const freeId = setupOf('Free', free)
const freeEst = await apply(freeId, { estimate_only: true, max_cost_usd: 0.01 })
assert.ok('ok' in freeEst && 'estimate' in freeEst.ok)
assert.equal(freeEst.ok.estimate.over_ceiling, false)
assert.equal(freeEst.ok.estimate.ceiling_problem, null)
assert.equal(freeEst.ok.estimate.max_cost_usd, 0.01)
ok('a free setup (clean and formula) passes a $0.01 ceiling')

const pricedId = setupOf('Priced', { v: 1, inputs: ['Name'], keys: [], steps: [ai('Fit', 'test/priced')] })
const est = await apply(pricedId, { estimate_only: true, max_cost_usd: 0.000001 })
assert.ok('ok' in est && 'estimate' in est.ok)
assert.equal(est.ok.estimate.over_ceiling, true)
assert.match(est.ok.estimate.ceiling_problem ?? '', /more than the \$0\.000001 ceiling/)
const refused = await apply(pricedId, { max_cost_usd: 0.000001 })
assert.ok('fail' in refused && refused.fail === 'over_ceiling')
assert.match(refused.message,
  /^One row could cost up to \$0\.25, more than the \$0\.000001 ceiling \(max_cost_usd\), so /)
assert.equal((refused.estimate as { over_ceiling: boolean }).over_ceiling, true)
assert.equal(count('SELECT COUNT(*) FROM setup_runs'), 0)
assert.equal(count('SELECT COUNT(*) FROM ai_runs'), 0)
assert.deepEqual(columns(), ['Name'])
ok('a ceiling under one row: estimate_only says over_ceiling, a start is refused and creates nothing')

// One row's most for the AI step: its prompt's bytes and 8,000 output tokens at $30/M, about $0.24.
const fit = est.ok.estimate
const high = fit.high_usd, most = fit.row_most_usd
assert.equal(fit.steps[0].row_most_usd, most)
assert.ok(most > 0.24 && most < 0.25 && most > high, `row most ${most}, high ${high}`)
// Over one row, under the high end plus one row's most: it would start, and the estimate notes it may pause.
const short = await apply(pricedId, { estimate_only: true, max_cost_usd: Math.ceil((high / 2 + most) * 1e6) / 1e6 })
assert.ok('ok' in short && 'estimate' in short.ok)
assert.equal(short.ok.estimate.over_ceiling, false)
assert.match(short.ok.estimate.ceiling_note ?? '', /it starts, and pauses where the ceiling runs out/)
assert.equal(count('SELECT COUNT(*) FROM setup_runs'), 0)
const covers = await apply(pricedId, { estimate_only: true, max_cost_usd: Math.ceil((high + most) * 1e6) / 1e6 })
assert.ok('ok' in covers && 'estimate' in covers.ok && covers.ok.estimate.over_ceiling === false)
assert.equal(covers.ok.estimate.ceiling_note, null)
const twoId = setupOf('Two', {
  v: 1, inputs: ['Name'], keys: [], steps: [ai('P', 'test/priced'), ai('Q', 'test/priced')],
})
const two = await apply(twoId, { estimate_only: true, max_cost_usd: Math.ceil((2 * high + most) * 1e6) / 1e6 })
assert.ok('ok' in two && 'estimate' in two.ok)
assert.equal(two.ok.estimate.row_most_usd, Math.round(2 * most * 1e6) / 1e6)
// Side by side each needs room for one row at its most first: this ceiling holds only one.
assert.equal(two.ok.estimate.over_ceiling, true)
const least = `\\$${(Math.ceil(2 * most * 100) / 100).toFixed(2)}`
assert.match(two.ok.estimate.ceiling_problem ?? '', new RegExp(`^The 2 columns it runs first need room for one row `
  + `each, up to ${least} together, more than the \\$[\\d.]+ ceiling \\(max_cost_usd\\), so they couldn't all start\\. `
  + `Raise max_cost_usd to at least ${least}\\.$`))
const both = await apply(twoId, { estimate_only: true, max_cost_usd: Math.ceil(2 * most * 1e6) / 1e6 })
assert.ok('ok' in both && 'estimate' in both.ok)
assert.equal(both.ok.estimate.ceiling_problem, null)
assert.match(both.ok.estimate.ceiling_note ?? '', /could cost up to \$[\d.]+, more than the/)
ok("the note counts one row's most for each AI step; two side by side need room for one row each to start")

// A negative listed price (one that varies) is no known price; a routing variant is priced as its model.
const unpricedId = setupOf('Unpriced', { v: 1, inputs: ['Name'], keys: [], steps: [ai('Guess', 'test/varies')] })
const noPrice = await apply(unpricedId, { max_cost_usd: 100 })
assert.ok('fail' in noPrice && noPrice.fail === 'over_ceiling')
assert.match(noPrice.message, /No price is known for "Guess \(Output\)".*allow_unpriced: true/)
const allowed = await apply(unpricedId, { estimate_only: true, max_cost_usd: 100, allow_unpriced: true })
assert.ok('ok' in allowed && 'estimate' in allowed.ok && allowed.ok.estimate.over_ceiling === false)
assert.match(allowed.ok.estimate.ceiling_note ?? '',
  /last rows: it stops once what was billed reaches the \$100\.00 ceiling \(max_cost_usd\)\. Rows already out then can/)
assert.equal(count('SELECT COUNT(*) FROM setup_runs'), 0)
const nitroId = setupOf('Nitro', { v: 1, inputs: ['Name'], keys: [], steps: [ai('Fast', 'test/priced:nitro')] })
const nitro = await apply(nitroId, { estimate_only: true, max_cost_usd: 100 })
assert.ok('ok' in nitro && 'estimate' in nitro.ok && nitro.ok.estimate.unpriced.length === 0)
assert.equal(nitro.ok.estimate.over_ceiling, false)
ok('a step with no known price: refused without allow_unpriced, let through with it; :nitro is priced')

// --- Each step's limit as it starts ------------------------------------------------
// Three AI steps (A and B side by side, then C) under a $1 ceiling, estimated at $0.20, $0.30 and $0.10.
const chain: Spec = { v: 1, inputs: ['Name'], keys: [], steps: [ai('A', 'test/priced'), ai('B', 'test/priced'),
  { ...ai('C', 'test/priced'), prompt: 'Use /a_output' }, { kind: 'clean', name: 'T', source: 'Name', cleaner: 'trim',
    options: {}, autoRun: false }] }
const ceiling = setupCeilingOf({ rows: 5, low_usd: 0, high_usd: 0.6, unpriced: [], steps: [
  { high_usd: 0.2 }, { high_usd: 0.3 }, { high_usd: 0.1 }, { high_usd: null, free: true },
] } as never, { maxCostUsd: 1, allowUnpriced: false })
assert.deepEqual(ceiling, { maxCostUsd: 1, allowUnpriced: false, highUsd: [0.2, 0.3, 0.1, 0], rowMostUsd: [0, 0, 0, 0],
  rowStartUsd: [0.2, 0.3, 0.1, 0] })
const rec = insertSetupRun({ userId: uid, sheetId: sid, setupId: pricedId, setupName: 'Chain',
  plan: { spec: chain, layers: [0, 0, 1, 0], ceiling }, targetRowIds: null, allowSecrets: true, autoRun: false })
const r = () => loadSetupRun(rec)!
const waiting = (): Step[] => chain.steps.map(() => ({ state: 'waiting' }))
const aiRun = (status: string, limit: number | null, spent: number) => {
  const id = uuid()
  db.prepare(`INSERT INTO ai_runs (id, sheet_id, user_id, column_name, prompt, model, status, spend_limit_usd)
    VALUES (?,?,?,'X (Output)','p','test/priced',?,?)`).run(id, sid, uid, status, limit)
  db.prepare('UPDATE run_usage SET ai_cost_usd = ? WHERE run_id = ?').run(spent, id)
  return id
}
const near = (a: unknown, b: number) => typeof a === 'number' && Math.abs(a - b) < 1e-9

let gate = stepGate(r(), 0, waiting())
assert.ok('limitUsd' in gate && near(gate.limitUsd, 0.6), JSON.stringify(gate))
ok('the first step gets the ceiling less the high ends of the steps not started ($1 - $0.30 - $0.10)')

const a = aiRun('running', 0.6, 0.05)
const steps = waiting()
steps[0] = { state: 'running', kind: 'ai', runId: a }
gate = stepGate(r(), 1, steps)
assert.ok('limitUsd' in gate && near(gate.limitUsd, 0.3), JSON.stringify(gate))
ok('a step beside a running one: that one counts at its own limit, so this gets its own high end ($0.30)')

db.prepare("UPDATE ai_runs SET status = 'completed' WHERE id = ?").run(a)
db.prepare('UPDATE run_usage SET ai_cost_usd = 0.15 WHERE run_id = ?').run(a)
steps[0] = { state: 'done', kind: 'ai', runId: a }
steps[1] = { state: 'done', kind: 'ai', runId: aiRun('completed', 0.3, 0.25) }
gate = stepGate(r(), 2, steps)
assert.ok('limitUsd' in gate && near(gate.limitUsd, 0.6), JSON.stringify(gate))
ok('a later step gets what the finished ones left ($1 - $0.15 - $0.25)')

steps[1] = { state: 'done', kind: 'ai', runId: aiRun('completed', null, 0.8) }
gate = stepGate(r(), 2, steps)
assert.ok('refused' in gate)
assert.match(gate.refused, /^it could cost up to \$0\.10, and \$0\.95 of the \$1\.00 ceiling is spent or held\. Stop/)
assert.match(gate.refused, /and the new ceiling counts only what it spends from then on\.$/)
steps[1] = { state: 'done', kind: 'ai', runId: aiRun('completed', null, 0.75) }
gate = stepGate(r(), 2, steps)
assert.ok('limitUsd' in gate && near(gate.limitUsd, 0.1), JSON.stringify(gate))
ok('a step whose high end no longer fits is refused, saying what is spent and held; one that just fits starts')

assert.deepEqual(stepGate(r(), 3, steps), { limitUsd: null })
const noPriceRec = insertSetupRun({ userId: uid, sheetId: sid, setupId: pricedId, setupName: 'Chain',
  plan: { spec: chain, layers: [0, 0, 1, 0], ceiling: { ...ceiling, highUsd: [null, 0.3, 0.1, 0] } },
  targetRowIds: null, allowSecrets: true, autoRun: false })
assert.deepEqual(stepGate(loadSetupRun(noPriceRec)!, 0, waiting()), { wait: true })
const plainRec = insertSetupRun({ userId: uid, sheetId: sid, setupId: pricedId, setupName: 'Chain',
  plan: { spec: chain, layers: [0, 0, 1, 0] }, targetRowIds: null, allowSecrets: true, autoRun: false })
assert.deepEqual(stepGate(loadSetupRun(plainRec)!, 0, waiting()), { limitUsd: null })
ok('a free step and a setup without a ceiling: no limit; a step with no price waits for the one beside it')

// --- Steps with no known price (allow_unpriced) keep to the ceiling too -------------------------------------------
// A record like the chain's (A and B side by side, then C), with these high ends under this ceiling.
const gates = (highUsd: Array<number | null>, maxCostUsd = 1, layers = [0, 0, 1, 0],
  rowStartUsd = highUsd.map(h => (h ?? 0) / 10)) => {
  const id = insertSetupRun({ userId: uid, sheetId: sid, setupId: pricedId, setupName: 'Chain', plan: { spec: chain,
    layers, ceiling: { ...ceiling, maxCostUsd, highUsd, rowStartUsd } }, targetRowIds: null, allowSecrets: true,
  autoRun: false })
  return (i: number, steps: Step[]) => stepGate(loadSetupRun(id)!, i, steps)
}
const limitOf = (g: ReturnType<typeof stepGate>) => ('limitUsd' in g ? g.limitUsd : g)
const started = (limit: number | null, spent = 0, status = 'running'): Step =>
  ({ state: status === 'running' ? 'running' : 'done', kind: 'ai', runId: aiRun(status, limit, spent) })
{
  // B (no price) beside A ($0.20), C ($0.10) later: A starts as if B weren't there; B waits for it, then gets the rest.
  const g = gates([0.2, null, 0.1, 0])
  const st = waiting()
  assert.deepEqual(g(1, st), { wait: true })
  assert.ok(near(limitOf(g(0, st)), 1))
  st[0] = started(1, 0.05)
  assert.deepEqual(g(1, st), { wait: true })
  st[0] = started(1, 0.2, 'completed')
  assert.ok(near(limitOf(g(1, st)), 0.8))
}
{
  // A ceiling that is just the priced steps' need covers them, whatever is beside them.
  const g = gates([0.2, 0.3, null, 0], 0.5, [0, 0, 0, 0])
  const st = waiting()
  assert.ok(near(limitOf(g(0, st)), 0.2))
  st[0] = started(0.2)
  assert.ok(near(limitOf(g(1, st)), 0.3))
  st[1] = started(0.3, 0.1, 'completed')
  assert.deepEqual(g(2, st), { wait: true })
  st[0] = started(0.2, 0.15, 'completed')
  assert.ok(near(limitOf(g(2, st)), 0.25))
}
{
  // Under their need the priced ones share by their high ends as without it, each with room for one row.
  const g = gates([0.2, 0.3, null, 0], 0.25, [0, 0, 0, 0])
  const st = waiting()
  assert.ok(near(limitOf(g(0, st)), 0.1))
  st[0] = started(0.1)
  assert.ok(near(limitOf(g(1, st)), 0.15))
}
{
  // Two with no price share what is there evenly, in either order.
  const g = gates([null, null, 0.1, 0])
  const st = waiting()
  assert.ok(near(limitOf(g(0, st)), 0.5) && near(limitOf(g(1, st)), 0.5))
  st[0] = started(0.5)
  assert.ok(near(limitOf(g(1, st)), 0.5))
}
{
  // Nothing is held for later steps: alone in its layer it gets all of a ceiling that is just the priced ones' need,
  // and the priced step after it starts on what it left, though that is less than its high end.
  const g = gates([null, 0, 0.1, 0], 0.1)
  const st = waiting()
  st[1] = { state: 'done', note: 'No row needed it.' }
  assert.ok(near(limitOf(g(0, st)), 0.1))
  st[0] = started(0.1, 0.06, 'completed')
  assert.ok(near(limitOf(g(2, st)), 0.04))
}
{
  // The ceiling spent: it waits only while one like it is going; two side by side are refused, never each waiting for
  // the other.
  const g = gates([null, null, 0.1, 0], 1, [1, 1, 0, 0])
  const st = waiting()
  st[2] = started(0.2, 0.2, 'completed')
  st[0] = started(0.8)
  assert.deepEqual(g(1, st), { wait: true })
  st[0] = { state: 'waiting' }
  st[2] = started(1, 1, 'completed')
  for (const i of [0, 1]) {
    const none = g(i, st)
    assert.ok('refused' in none, `step ${i}`)
    assert.match(none.refused, /^it has no known price, and the \$1\.00 ceiling \(max_cost_usd\) is spent\. /)
  }
}
{
  // One that needs nothing as far as Cubex knows gets what the others beside it don't need, as without it.
  assert.ok(near(limitOf(gates([0, null, 0.1, 0])(0, waiting())), 1))
  assert.ok(near(limitOf(gates([0, 0.3, 0.1, 0])(0, waiting())), 0.6))
}
ok('a step with no price starts after the priced ones beside it, on what they left; they start as without it')

// A waterfall's calls cut off count as spent too.
const fall = uuid()
db.prepare(`INSERT INTO http_runs (id, sheet_id, user_id, config, status, ai_cut_off_micro)
  VALUES (?,?,?,'{"waterfall":{"spendLimitUsd":0.3}}','completed',100000)`).run(fall, sid, uid)
const afterFall = waiting()
afterFall[0] = { state: 'done', kind: 'http', runId: fall }
afterFall[1] = started(0.3, 0.25, 'completed')
gate = stepGate(r(), 2, afterFall)
assert.ok('limitUsd' in gate && near(gate.limitUsd, 0.65), JSON.stringify(gate))
ok("a waterfall step's cut-off calls count as spent ($1 - $0.10 - $0.25)")

// Each AI step also needs one row at its most ($0.05 here): steps not started hold theirs too.
const withMost = { ...ceiling, rowMostUsd: [0.05, 0.05, 0.05, 0] }
const mostRec = insertSetupRun({ userId: uid, sheetId: sid, setupId: pricedId, setupName: 'Chain',
  plan: { spec: chain, layers: [0, 0, 1, 0], ceiling: withMost }, targetRowIds: null, allowSecrets: true,
  autoRun: false })
gate = stepGate(loadSetupRun(mostRec)!, 0, waiting())
assert.ok('limitUsd' in gate && near(gate.limitUsd, 0.5), JSON.stringify(gate))
const late = waiting()
late[0] = { state: 'done', kind: 'ai', runId: aiRun('completed', null, 0.5) }
late[1] = { state: 'done', kind: 'ai', runId: aiRun('completed', null, 0.36) }
gate = stepGate(loadSetupRun(mostRec)!, 2, late)
assert.ok('refused' in gate, 'left $0.14: its $0.10 fits, but not with one row at its most')
assert.match(gate.refused, /^it could cost up to \$0\.10, and its spend limit needs room for one row at its most on /)
late[1] = { state: 'done', kind: 'ai', runId: aiRun('completed', null, 0.35) }
gate = stepGate(loadSetupRun(mostRec)!, 2, late)
assert.ok('limitUsd' in gate && near(gate.limitUsd, 0.15), JSON.stringify(gate))
ok("each AI step needs its high end and one row's most: the first gets $1 - $0.35 - $0.15; a late one needs both")

// An earlier AI step's calls cut off before they answered may be billed: their most counts as spent.
const cut = waiting()
cut[0] = { state: 'done', kind: 'ai', runId: aiRun('completed', 0.6, 0.15) }
cut[1] = { state: 'done', kind: 'ai', runId: aiRun('completed', 0.3, 0.25) }
db.prepare('UPDATE ai_runs SET spend_cut_off_micro = 100000 WHERE id = ?').run(cut[1].runId)
gate = stepGate(r(), 2, cut)
assert.ok('limitUsd' in gate && near(gate.limitUsd, 0.5), JSON.stringify(gate))
cut[1] = { state: 'running', kind: 'ai', runId: aiRun('running', 0.3, 0.25) }
db.prepare('UPDATE ai_runs SET spend_cut_off_micro = 100000 WHERE id = ?').run(cut[1].runId)
gate = stepGate(r(), 2, cut)
// Past its own limit with them: it counts what it spent and they hold, not its limit.
assert.ok('limitUsd' in gate && near(gate.limitUsd, 0.5), JSON.stringify(gate))
ok("an earlier AI step's cut-off calls count as spent: $1 - $0.15 - ($0.25 + $0.10), also while it runs")

// --- A ceiling below every step's high end ($0.30 for $0.60): it starts and pauses where it runs out -------------
// Each step's one row is its high end over its 10 rows; A and B share the first layer, C waits for it.
const under = setupCeilingOf({ rows: 10, low_usd: 0, high_usd: 0.6, unpriced: [], steps: [
  { high_usd: 0.2, rows: 10, layer: 1 }, { high_usd: 0.3, rows: 10, layer: 1 }, { high_usd: 0.1, rows: 10, layer: 2 },
  { high_usd: null, free: true, layer: 1 },
] } as never, { maxCostUsd: 0.3, allowUnpriced: false })
assert.deepEqual(under.rowStartUsd, [0.02, 0.03, 0.01, 0])
const underRec = insertSetupRun({ userId: uid, sheetId: sid, setupId: pricedId, setupName: 'Chain',
  plan: { spec: chain, layers: [0, 0, 1, 0], ceiling: under }, targetRowIds: null, allowSecrets: true, autoRun: false })
const u = () => loadSetupRun(underRec)!
gate = stepGate(u(), 0, waiting())
assert.ok('limitUsd' in gate && near(gate.limitUsd, 0.12), JSON.stringify(gate))
const side = waiting()
side[0] = { state: 'running', kind: 'ai', runId: aiRun('running', 0.12, 0.01) }
gate = stepGate(u(), 1, side)
assert.ok('limitUsd' in gate && near(gate.limitUsd, 0.18), JSON.stringify(gate))
ok('under the ceiling, steps side by side share it by their high ends ($0.12 and $0.18); none is held for later')

side[0] = { state: 'done', kind: 'ai', runId: aiRun('completed', 0.12, 0.08) }
side[1] = { state: 'done', kind: 'ai', runId: aiRun('completed', 0.18, 0.15) }
gate = stepGate(u(), 2, side)
assert.ok('limitUsd' in gate && near(gate.limitUsd, 0.07), JSON.stringify(gate))
side[1] = { state: 'done', kind: 'ai', runId: aiRun('completed', 0.18, 0.215) }
gate = stepGate(u(), 2, side)
assert.ok('refused' in gate, JSON.stringify(gate))
assert.match(gate.refused, /^the \$0\.30 ceiling \(max_cost_usd\) has \$0\.005 left, less than one row of it can cost /)
assert.match(gate.refused, /Stop the setup, then use it again with a higher max_cost_usd: it carries on where/)
ok('a later step gets what the ones before it left ($0.07); left less than one row of it, it is refused with words')

// --- Through the runner: a step with no price first, under exactly what the estimate says covers the setup -------
{
  const path = await import('node:path')
  const { createRequire } = await import('node:module')
  const { encrypt } = await import('../../server/src/lib/crypto')
  const { Sidequest } = createRequire(path.resolve('server/src/queue.ts'))('sidequest')
  Sidequest.build = () => ({ enqueue: async () => ({}) })
  db.prepare('INSERT INTO settings (id, user_id, openrouter_api_key_encrypted) VALUES (?,?,?)')
    .run(uuid(), uid, encrypt('sk-or-test'))
  const id = setupOf('Open', { v: 1, inputs: ['Name'], keys: [], steps: [ai('Guess', 'test/varies'),
    { ...ai('Then', 'test/priced'), prompt: 'Rate /guess_output' }] })
  const priced = await apply(id, { estimate_only: true, max_cost_usd: 100, allow_unpriced: true })
  assert.ok('ok' in priced && 'estimate' in priced.ok)
  const e = priced.ok.estimate
  assert.match(e.ceiling_note ?? '',
    /^No price is known for "Guess \(Output\)", so it may pause before its last rows, or not start if the/)
  const max = Math.ceil((e.high_usd + e.row_most_usd) * 1e6) / 1e6
  const out = await apply(id, { max_cost_usd: max, allow_unpriced: true })
  assert.ok('ok' in out && 'setup_run' in out.ok, JSON.stringify(out))
  const run = () => db.prepare("SELECT spend_limit_usd AS lim FROM ai_runs WHERE column_name = 'Guess (Output)'")
    .get() as { lim: number | null } | undefined
  for (let i = 0; i < 200 && !run(); i++) await new Promise(r => setTimeout(r, 20))
  assert.ok(near(run()?.lim, max), `started with ${JSON.stringify(run())} of ${max}`)
  assert.equal(db.prepare('SELECT status FROM setup_runs WHERE id = ?').pluck()
    .get((out.ok.setup_run as { id: string }).id), 'running')
}
ok("a setup whose first step has no price starts under its estimate's own ceiling, that step with all of it")

server.close()
