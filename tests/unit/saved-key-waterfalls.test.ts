// Over 200 lines: one account and one waterfall setup, shared by every case of what its runs show.
// What a waterfall's HTTP step got back with a saved API key is read without the 'secrets' scope only where the run
// wrote it into one of the row's cells (lib/waterfall/agent-mask.ts): not a value that wasn't an answer, not one its
// check couldn't run on, not one whose column is gone, and nothing a dry run found. The run keeps that it used a key
// (services/run-saved-keys.ts), also when it only replays what an earlier run got with one, so renaming or deleting
// the key opens nothing. Asking again with a start's idempotency key answers what the start did, less those values.
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import { v4 as uuid } from 'uuid'
import { undoKit } from './run-undo-kit'

const k = undoKit('saved-key-waterfalls')
const { db, uid, ok, done, idle, sheet, cells } = k
const { Sidequest } = createRequire(path.resolve('server/src/queue.ts'))('sidequest')
Sidequest.build = () => ({ enqueue: async () => ({}) })
const { createSavedKey } = await import('../../server/src/services/saved-keys')
const { tokenWaterfall } = await import('../../server/src/services/waterfall-token-run')
const { runResultsAnswer } = await import('../../server/src/mcp/tools-run-results')
const { processWaterfallRow } = await import('../../server/src/services/waterfall-row')
const { keepAnswer } = await import('../../server/src/services/waterfall-journal')
const { keepForRetry } = await import('../../server/src/services/waterfall-retry-kept')
const { answerKey, settingsKey, stepReads } = await import('../../server/src/lib/waterfall/keys')

type Json = Record<string, any>
const ctx = (...scopes: string[]) => ({ userId: uid, tokenId: 'tok', scopes: new Set(scopes) }) as any
const PLAIN = ctx('read', 'write', 'run'), SECRETS = ctx('read', 'write', 'run', 'secrets')
const REFUSED = /needs the 'secrets' scope/
const HIDDEN = 'only-with-the-key'

let n = 0
const key = () => {
  const name = `finder-${n++}`
  const made = createSavedKey(uid, { name, key_type: 'api_key', key_value: `value-${n}`, description: null } as any)
  assert.ok('ok' in made, JSON.stringify(made))
  return { name, drop: () => db.prepare('DELETE FROM api_keys WHERE name = ?').run(name) }
}
const usedOf = (runId: string) => db.prepare('SELECT saved_keys_used FROM http_runs WHERE id = ?').pluck().get(runId)
const configOf = (runId: string) =>
  JSON.parse(db.prepare('SELECT config FROM http_runs WHERE id = ?').pluck().get(runId) as string) as Json
const over = (runId: string) =>
  db.prepare("UPDATE http_runs SET status = 'completed', placeholder_work = NULL WHERE id = ?").run(runId)

const askFor = (sid: string, header: string, more: Json = {}) => ({ sheet_id: sid, column_name: 'Found',
  result_type: 'email', inputs: { domain: 'Website' }, estimate_only: false, steps: [{ kind: 'http', label: 'Own API',
    url: 'https://api.example.com/find?d={{domain}}', headers: { Authorization: header }, value_path: '$.note' }],
  ...more })
const start = (c: any, ask: Json) => tokenWaterfall(c, ask, { estimateDefault: true }) as Promise<Json>

// A run started with 'secrets', its one row's trace and cells as given.
async function run(header: string, step: Json, written: Json, more: Json = {}) {
  const sid = sheet([{ Website: 'acme.example' }], ['Website'])
  const started = await start(SECRETS, askFor(sid, header, more))
  assert.ok('ok' in started, JSON.stringify(started))
  const runId = started.ok.run_id as string
  await idle(sid)
  answer(runId, step, written)
  over(runId)
  return { sid, runId }
}
function answer(runId: string, step: Json, written: Json) {
  const id = configOf(runId).waterfall.steps[0].id
  const steps = [{ id, label: 'Own API', kind: 'http', cost_usd: 0, ms: 5, ...step }]
  db.prepare(`INSERT INTO http_results (id, run_id, user_id, row_index, response_data, extracted_fields, status)
    VALUES (?,?,?,0,?,?, 'completed')`).run(uuid(), runId, uid, JSON.stringify({ _cubex: { waterfall: { v: 1,
    answered_by: step.outcome === 'answered' ? id : null, steps } } }), JSON.stringify(written))
}
const read = async (c: any, runId: string) => JSON.stringify(
  await runResultsAnswer(c, { run_type: 'waterfall', run_id: runId, status_filter: 'all' }))

await ok('a value in none of the row\'s cells is left out, and the step says so', async () => {
  const note = `internal ${HIDDEN}`
  const cases: Array<[string, Json, Json]> = [
    ["it wasn't an answer", { outcome: 'not_found', value: note }, { Found: '⏭️ Not found' }],
    ["its check couldn't run", { outcome: 'error', value: note, detail: 'The check failed.',
      check: { outcome: 'error', verdict: note, cost_usd: 0 } }, { Found: '❌ Own API: The check failed.' }],
    ['rejected, its column deleted', { outcome: 'rejected', value: note,
      check: { outcome: 'failed', verdict: note, cost_usd: 0 } }, { Found: '⏭️ Not found' }],
  ]
  for (const [what, step, written] of cases) {
    for (const gone of [false, true]) {
      const saved = key()
      const { runId } = await run(`Bearer /${saved.name}`, step, written)
      if (gone) saved.drop()
      const plain = await read(PLAIN, runId)
      assert.ok(!plain.includes(HIDDEN), `${what}: ${plain}`)
      assert.match(plain, REFUSED, what)
      assert.ok(plain.includes(step.outcome), `${what}: what happened still shows`)
      // In the step itself: the cell holds the same words.
      if (step.detail) assert.ok(plain.includes(`"detail":"${step.detail} What`), `${what}: why it failed still shows`)
      assert.ok((await read(SECRETS, runId)).includes(note), `${what}: 'secrets' reads it`)
    }
  }
})

await ok('a value the run wrote into a cell is read as before, answered or rejected, with its check', async () => {
  for (const [outcome, check] of [['answered', 'passed'], ['rejected', 'failed']]) {
    const { runId } = await run(`Bearer /${key().name}`, { outcome, value: 'ann@acme.example',
      check: { outcome: check, verdict: 'checked-word', cost_usd: 0 } }, { 'Found (Own API)': 'ann@acme.example' })
    const plain = await read(PLAIN, runId)
    assert.match(plain, /"value":"ann@acme\.example"/, plain)
    assert.ok(plain.includes('checked-word'))
  }
})

await ok('a waterfall that reads no key shows the whole trace', async () => {
  const { runId } = await run('Bearer typed-in', { outcome: 'not_found', value: HIDDEN }, {})
  assert.equal(usedOf(runId), 0)
  assert.ok((await read(PLAIN, runId)).includes(HIDDEN))
})

await ok('a dry run shows nothing its step got, its answer included, however it is read', async () => {
  const saved = key()
  const sid = sheet([{ Website: 'acme.example' }], ['Website'])
  const ask = askFor(sid, `Bearer /${saved.name}`,
    { dry_run: true, estimate_only: undefined, idempotency_key: 'dry-1' })
  const first = start(SECRETS, ask)
  let runId = ''
  while (!runId) {
    await new Promise(r => setTimeout(r, 10))
    runId = db.prepare('SELECT id FROM http_runs WHERE sheet_id = ?').pluck().get(sid) as string ?? ''
  }
  assert.equal(usedOf(runId), 1)
  answer(runId, { outcome: 'answered', value: `ann.${HIDDEN}@acme.example` }, {})
  over(runId)
  const full = JSON.stringify(await first)
  assert.equal(full.split(HIDDEN).length, 3, `the token with 'secrets' reads the row's value and the step's: ${full}`)
  for (const gone of [false, true]) {
    if (gone) saved.drop()
    const plain = await read(PLAIN, runId)
    assert.ok(!plain.includes(HIDDEN), plain)
    assert.match(plain, REFUSED)
    // Asked again: refused as the start is while the key is there; after that, answered without the value.
    const again = await start(PLAIN, ask)
    assert.equal(again.fail, gone ? undefined : 'forbidden', JSON.stringify(again))
    assert.match(JSON.stringify(again), REFUSED)
    assert.ok(!JSON.stringify(again).includes(HIDDEN), JSON.stringify(again))
    if (gone) assert.equal(again.ok.rows[0].value, '')
    assert.ok(JSON.stringify(await start(SECRETS, ask)).includes(HIDDEN))
  }
})

await ok("a token's own start asked again answers its run, whatever the run has been marked since", async () => {
  // 1: it replayed what an earlier run got with a key since deleted. NULL: it started just before an update.
  for (const mark of [0, 1, null]) {
    const sid = sheet([{ Website: 'acme.example' }], ['Website'])
    const ask = askFor(sid, 'Bearer typed-in', { idempotency_key: `start-${mark}` })
    const first = await start(PLAIN, ask)
    assert.ok('ok' in first, JSON.stringify(first))
    await idle(sid)
    db.prepare('UPDATE http_runs SET saved_keys_used = ? WHERE id = ?').run(mark, first.ok.run_id)
    const again = await start(PLAIN, ask)
    assert.ok('ok' in again, `${mark}: ${JSON.stringify(again)}`)
    assert.equal(again.ok.run_id, first.ok.run_id)
  }
})

// ---- A row that replays what an earlier run got ----
// The earlier run's step answer kept, then the same step on the same row in a new run whose key is gone.
async function replays(how: 'auto-run' | 'retry', usedBefore: 0 | 1 | null, kind = 'http') {
  const saved = key()
  const { sid, runId: earlier } = await run(`Bearer /${saved.name}`, { outcome: 'not_found', value: 'x' }, {})
  db.prepare('UPDATE http_runs SET saved_keys_used = ? WHERE id = ?').run(usedBefore, earlier)
  saved.drop()
  const config = configOf(earlier) as any
  const w = config.waterfall, step = w.steps[0]
  if (how === 'retry') {
    w.rows = { ...w.rows, status: 'failed' }
    step.check = { choices: { kind: 'verify', accept: 'strict' }, built: { kind: 'verify' } }
  }
  if (kind !== 'http') Object.assign(step, { choices: { kind, formula: '1' }, built: { kind } })
  const later = uuid()
  db.prepare(`INSERT INTO http_runs (id, sheet_id, user_id, config, status, master_column_name, saved_keys_used)
    VALUES (?,?,?,?, 'running', 'Found', 0)`).run(later, sid, uid, JSON.stringify(config))
  const row = db.prepare('SELECT id, data FROM rows WHERE sheet_id = ?').get(sid) as { id: string; data: string }
  const keys = w.inputs.map((i: Json) => i.key) as string[]
  const stepKey = answerKey(settingsKey(w, step), stepReads(step, keys), { domain: 'acme.example' })
  if (how === 'auto-run') {
    keepAnswer({ userId: uid, scope: 'a:entry', rowRef: row.id, stepKey }, earlier,
      { outcome: 'not_found', value: '', got: `internal ${HIDDEN}`, costUsd: 0 } as any, { ai: false, keep: true })
  } else {
    keepForRetry(uid, row.id, earlier, [step.id], [{ stepId: step.id, stepKey, kept: { outcome: 'answered',
      value: `ann.${HIDDEN}@acme.example`, costUsd: 0, verdict: { verdict: 'invalid', word: null } } as any }])
  }
  const run2 = db.prepare('SELECT * FROM http_runs WHERE id = ?').get(later) as any
  const wrote = await processWaterfallRow({ run: run2, config, generation: run2.worker_generation, ai: null,
    enrich: { runId: later, autorunId: how === 'auto-run' ? 'entry' : null } as any,
    signal: new AbortController().signal, stopped: () => false, halt: assert.fail, allowSavedKeys: false,
    columns: () => ['Website', 'Found'], formulas: {} as any, lookups: {} as any,
  }, { rowIndex: 0, rowId: row.id, data: JSON.parse(row.data) } as any)
  assert.ok(wrote, 'the row is written')
  return { sid, later }
}

await ok("a run that replays what an earlier one got with a key counts as one that used it", async () => {
  for (const how of ['auto-run', 'retry'] as const) {
    for (const before of [1, null, 0] as const) {
      const { sid, later } = await replays(how, before)
      const what = `${how}, the earlier run ${before}`
      assert.equal(usedOf(later), before === 0 ? 0 : 1, what)
      assert.ok((await read(SECRETS, later)).includes(HIDDEN), `${what}: replayed`)
      // The columns the run fills hold no such value here: its trace is all there is.
      assert.ok(!JSON.stringify(cells(sid, 'Found')).includes(HIDDEN), what)
      const stepCells = db.prepare('SELECT extracted_fields FROM http_results WHERE run_id = ?').pluck().get(later)
      const inCell = String(stepCells).includes(HIDDEN)
      assert.equal((await read(PLAIN, later)).includes(HIDDEN), before === 0 || inCell, what)
    }
  }
})

await ok('what another kind of step got earlier marks nothing: only an HTTP step reads a saved key', async () => {
  const { later } = await replays('auto-run', 1, 'formula')
  assert.ok((await read(PLAIN, later)).includes(HIDDEN), 'replayed, and shown')
  assert.equal(usedOf(later), 0)
})

done()
