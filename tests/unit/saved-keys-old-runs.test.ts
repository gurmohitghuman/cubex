// Runs from before http_runs.saved_keys_used (migration 082) are worked out once in the background
// (services/saved-keys-old-runs.ts), from what each left: an enrichment never used a saved key, a waterfall did when
// a step named one, an HTTP API run when a row's kept request shows one, also under a name the key no longer has.
// Until its turn a run counts as one that did, a run its own rows marked meanwhile stays marked, a sheet whose rows
// are moving is waited for, and many runs or rows never hold the server.
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import { v4 as uuid } from 'uuid'
import { undoKit } from './run-undo-kit'

const k = undoKit('saved-keys-old-runs')
const { db, uid, ok, done, sheet } = k
const { workOutOldRuns } = await import('../../server/src/services/saved-keys-old-runs')
const { answersNeedSecrets, columnAnswersNeedSecrets } = await import('../../server/src/services/run-saved-keys')
const { withSheetBusy } = await import('../../server/src/lib/sheet-busy')
const { holdForTest, releaseTestHold } = await import('../../server/src/lib/sheet-test-hold')
const { HEAVY_JOB_RETRY_MS } = await import('../../server/src/lib/constants')

const usedOf = (id: string) => db.prepare('SELECT saved_keys_used FROM http_runs WHERE id = ?').pluck().get(id)
const HTTP = (header: string) => ({ requestConfig: { method: 'GET', url: 'https://api.example.com/{{Name}}',
  headers: { Authorization: header } }, responseMapping: [], previewSize: 1 })
// A waterfall's setup as its start makes it, its step's header changed after (a key renamed since names nothing).
const { Sidequest } = createRequire(path.resolve('server/src/queue.ts'))('sidequest')
Sidequest.build = () => ({ enqueue: async () => ({}) })
const { tokenWaterfall } = await import('../../server/src/services/waterfall-token-run')
const real = await (async () => {
  const sid = sheet([{ 'Web site': 'acme.example', Name: 'P0' }], ['Web site', 'Name'])
  const out = await tokenWaterfall({ userId: uid, tokenId: 't', scopes: new Set(['read', 'run']) } as any, {
    sheet_id: sid, column_name: 'Found', result_type: 'email', inputs: { domain: 'Web site', who: 'Name' },
    estimate_only: false, steps: [{ kind: 'http', label: 'Own', value_path: '$.email',
      url: 'https://api.example.com/v1/find?d={{domain}}&n=/who', headers: { Authorization: 'HEADER' } }],
  }, { estimateDefault: true }) as any
  assert.ok('ok' in out, JSON.stringify(out))
  await k.idle(sid)
  return db.prepare('SELECT config FROM http_runs WHERE id = ?').pluck().get(out.ok.run_id) as string
})()
const WATERFALL = (header: string) => real.replace('HEADER', header)

// A run as an older version left it: the column isn't named, so it is NULL.
let made = 0
function oldRun(sid: string, config: unknown, o: { allow?: number; rows?: number; keyedRow?: number } = {}): string {
  const id = uuid()
  db.prepare(`INSERT INTO http_runs (id, sheet_id, user_id, config, status, master_column_name, allow_secrets)
    VALUES (?,?,?,?, 'completed', ?, ?)`).run(id, sid, uid,
    typeof config === 'string' ? config : JSON.stringify(config), `Column ${made++}`, o.allow ?? 1)
  const ins = db.prepare(`INSERT INTO http_results (id, run_id, user_id, row_index, request_config, response_data,
    status) VALUES (?,?,?,?,?, '{"a":1}', 'completed')`)
  db.transaction(() => {
    for (let i = 0; i < (o.rows ?? 2); i++) {
      const sent = i === o.keyedRow ? 'Bearer [REDACTED:a name it had then]' : 'Bearer typed-in'
      ins.run(uuid(), id, uid, i, JSON.stringify({ url: `https://api.example.com/P${i}`,
        headers: { Authorization: sent } }))
    }
  }).immediate()
  return id
}
const need = (id: string) => answersNeedSecrets(id, uid, false)

await ok('each kind of older run is worked out from what it left, and nothing is open before that', async () => {
  const sid = sheet([{ Name: 'P0' }], ['Name'])
  const cases: Array<[string, string, 0 | 1]> = [
    ['an enrichment', oldRun(sid, { ...HTTP('Bearer {{vendor}}'),
      enrichment: { v: 1, kind: 'single', toolId: 't' } }, { allow: 0 }), 0],
    ['no name in the request', oldRun(sid, { ...HTTP('Bearer typed-in'), requestConfig: { method: 'GET',
      url: 'https://api.example.com' } }), 0],
    ['only a column in the request', oldRun(sid, HTTP('Bearer typed-in')), 0],
    ['a key since renamed or deleted', oldRun(sid, HTTP('Bearer {{vendor}}'), { keyedRow: 0 }), 1],
    ['a key only a late row read', oldRun(sid, HTTP('Bearer {{vendor}}'), { rows: 1300, keyedRow: 1299 }), 1],
    ['a key, its saved keys turned off by a resume',
      oldRun(sid, HTTP('Bearer {{vendor}}'), { allow: 0, keyedRow: 1 }), 1],
    ['a waterfall that named one', oldRun(sid, WATERFALL('Bearer /finder'), { allow: 1 }), 1],
    ['such a waterfall resumed with saved keys off', oldRun(sid, WATERFALL('Bearer /finder'), { allow: 0 }), 1],
    ['a waterfall that named none', oldRun(sid, WATERFALL('Bearer typed-in'), { allow: 0 }), 0],
    ['a setup nobody can read, with a key in a row', oldRun(sid, '{not json', { keyedRow: 1 }), 1],
    ['a setup nobody can read, without', oldRun(sid, '{not json'), 0],
  ]
  for (const [what, id] of cases) {
    assert.equal(usedOf(id), null, what)
    assert.match(need(id) ?? '', /still checking.*'secrets' scope/, `${what}: closed until worked out`)
    assert.equal(answersNeedSecrets(id, uid, true), null)
  }
  await workOutOldRuns()
  for (const [what, id, want] of cases) {
    assert.equal(usedOf(id), want, what)
    assert.equal(need(id) !== null, want === 1, what)
  }
})

await ok('a run marked by its own rows meanwhile stays marked', async () => {
  const sid = sheet([{ Name: 'P0' }], ['Name'])
  const id = oldRun(sid, HTTP('Bearer {{vendor}}'), { rows: 1500 })
  const pass = workOutOldRuns()
  db.prepare('UPDATE http_runs SET saved_keys_used = 1 WHERE id = ?').run(id)
  await pass
  assert.equal(usedOf(id), 1)
})

await ok('a sheet that is busy is waited for, its run closed meanwhile', async () => {
  const sid = sheet([{ Name: 'P0' }], ['Name'])
  const id = oldRun(sid, HTTP('Bearer typed-in'))
  let free = () => {}
  const held = withSheetBusy(sid, 'sorting', () => new Promise<void>(r => { free = r }))
  const pass = workOutOldRuns()
  await new Promise(r => setTimeout(r, 60))
  assert.equal(usedOf(id), null)
  assert.ok(need(id))
  free()
  await held
  const beat = setInterval(() => {}, 50)   // the wait itself doesn't keep a process alive
  await pass
  clearInterval(beat)
  assert.equal(usedOf(id), 0)
  assert.ok(HEAVY_JOB_RETRY_MS > 0)
})

await ok('a busy sheet holds up no other, and a sheet tried on a copy is worked out meanwhile', async () => {
  // The runs are found sheet by sheet, in the order of the sheets' ids: the busy one's come first.
  const [busySheet, tested, other] = [0, 1, 2].map(() => sheet([{ Name: 'P0' }], ['Name'])).sort()
  const waiting = [0, 1, 2].map(() => oldRun(busySheet, HTTP('Bearer typed-in')))
  const free = [oldRun(tested, HTTP('Bearer typed-in')), oldRun(other, HTTP('Bearer {{vendor}}'), { keyedRow: 0 })]
  holdForTest(tested)
  let end = () => {}
  const held = withSheetBusy(busySheet, 'sorting', () => new Promise<void>(r => { end = r }))
  const beat = setInterval(() => {}, 50)
  const pass = workOutOldRuns()
  await new Promise(r => setTimeout(r, Math.min(1000, HEAVY_JOB_RETRY_MS / 2)))
  const meanwhile = [free.map(usedOf), waiting.map(usedOf)]
  end()
  releaseTestHold(tested)
  await held
  await pass
  clearInterval(beat)
  assert.deepEqual(meanwhile, [[0, 1], [null, null, null]], 'the others are done before the busy one is asked again')
  assert.deepEqual(waiting.map(usedOf), [0, 0, 0])
})

await ok("a column's runs: one that used a key closes it, found through the index", () => {
  const sid = sheet([{ Name: 'P0' }], ['Name'])
  const insert = db.prepare(`INSERT INTO http_runs (id, sheet_id, user_id, config, status, master_column_name,
    allow_secrets, saved_keys_used) VALUES (?,?,?,?, 'completed', 'Vendor', 1, ?)`)
  insert.run(uuid(), sid, uid, JSON.stringify(HTTP('x')), 0)
  assert.equal(columnAnswersNeedSecrets(sid, uid, 'Vendor', false), null)
  insert.run(uuid(), sid, uid, JSON.stringify(HTTP('x')), 1)
  insert.run(uuid(), sid, uid, JSON.stringify(HTTP('x')), 0)
  assert.match(columnAnswersNeedSecrets(sid, uid, 'Vendor', false) ?? '', /^"Vendor"'s requests used a saved API key: /)
  assert.equal(columnAnswersNeedSecrets(sid, uid, 'Vendor', true), null)
  assert.equal(columnAnswersNeedSecrets(sid, uid, 'Other', false), null)
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT config FROM http_runs WHERE sheet_id = ? AND master_column_name = ?
    AND saved_keys_used IS NOT 0 AND +user_id = ? ORDER BY saved_keys_used DESC LIMIT 1`).all(sid, 'Vendor', uid)
  assert.match(JSON.stringify(plan), /idx_http_runs_saved_keys/)
})

await ok('20,000 older runs are worked out without holding the server', async () => {
  const sid = sheet([{ Name: 'P0' }], ['Name'])
  const ids: string[] = []
  db.transaction(() => { for (let i = 0; i < 20_000; i++) ids.push(uuid()) }).immediate()
  const run = db.prepare(`INSERT INTO http_runs (id, sheet_id, user_id, config, status, master_column_name)
    VALUES (?,?,?,?, 'completed', 'Auto')`)
  const res = db.prepare(`INSERT INTO http_results (id, run_id, user_id, row_index, request_config, status)
    VALUES (?,?,?,0,?, 'completed')`)
  const config = JSON.stringify({ ...HTTP('Bearer typed-in'), note: 'x'.repeat(3000) })
  db.transaction(() => ids.forEach((id, i) => {
    run.run(id, sid, uid, config)
    res.run(uuid(), id, uid, i === 19_999 ? '{"headers":"[REDACTED:k]"}' : '{}')
  })).immediate()
  let longest = 0, last = performance.now()
  const beat = setInterval(() => {
    const now = performance.now()
    longest = Math.max(longest, now - last)
    last = now
  }, 1)
  const began = performance.now()
  await workOutOldRuns()
  clearInterval(beat)
  console.log(`     ${Math.round(performance.now() - began)} ms, the longest wait for others ${Math.round(longest)} ms`)
  assert.equal(usedOf(ids[19_999]), 1)
  assert.equal(db.prepare("SELECT COUNT(*) FROM http_runs WHERE master_column_name = 'Auto' AND saved_keys_used = 0")
    .pluck().get(), 19_999)
  assert.ok(longest < 500, `held ${longest} ms`)
})

done()
