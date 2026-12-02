// A setup carrying columns on whose "Only run if" reads what the setup changes (services/setup-estimate-again.ts),
// on a migrated throwaway DB with OpenRouter's model list from a stand-in. The sheet: 5 people; an AI column
// "Fit (Output)" filled on the first, a formula "Link" following it, and columns whose rule kept out the other 4
// ("⏭️ Condition not met"): AI "Score (Output)" reading Link, AI "Rank (Output)" reading Fit's own output, and AI
// "Calm (Output)" reading only Name. The setup carries all four on (Fit fills its 4 empty rows):
//   - Score and Rank count the 4 rows their rule kept out (once Fit has run, the rule may pass there), with a price;
//     before, they counted only the rows the rule passes on now (none), so a ceiling missed them;
//   - Calm's rule reads nothing the setup changes: its kept-out rows stay out (nothing to run);
//   - the estimate writes nothing.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import assert from 'node:assert/strict'
import { v4 as uuid } from 'uuid'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }
const prices = http.createServer((req, res) => {
  req.resume()
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' })
    const pricing = { prompt: '0.00001', completion: '0.00003' }
    res.end(JSON.stringify({ data: [{ id: 'test/priced', name: 'p', pricing }] }))
  })
})
await new Promise<void>(resolve => prices.listen(0, '127.0.0.1', resolve))
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${(prices.address() as AddressInfo).port}/api/v1`

const { undoKit } = await import('./run-undo-kit')
const { insertSetup } = await import('../../server/src/services/setup-library')
const { applySetup } = await import('../../server/src/services/setup-apply')
const { applyInputOf } = await import('../../server/src/services/setup-apply-input')
const { CONDITION_NOT_MET } = await import('../../server/src/lib/run-markers')
type Spec = import('../../server/src/lib/setups/spec').SetupSpec
const { db, uid, ok, done, sheet } = undoKit('setup-estimate-rule')
console.error = () => {}

const rules: Record<string, string> = {
  Score: '{{Link}} is not empty', Rank: '{{Fit (Output)}} is not empty', Calm: '{{Name}} contains "zzz"',
}
const sid = sheet([0, 1, 2, 3, 4].map(i => ({
  Name: `Person ${i}`, 'Fit (Output)': i === 0 ? 'good' : '', Link: i === 0 ? 'good' : '',
  ...Object.fromEntries(Object.keys(rules).map(n => [`${n} (Output)`, i === 0 ? 'done' : CONDITION_NOT_MET])),
})), ['Name', 'Fit (Output)', 'Link', 'Score (Output)', 'Rank (Output)', 'Calm (Output)'])
const ai = (name: string, prompt: string, runIf: string | null) => ({
  kind: 'ai' as const, name, prompt, systemPrompt: null, model: 'test/priced', temperature: 0.7, maxChars: null,
  concurrency: null, webSearch: false, webFetch: false, search: null, outputColumns: null, runIf,
})
const steps = [ai('Fit', 'Describe /name', null), ...Object.entries(rules).map(([n, r]) => ai(n, 'Rate /name', r))]
for (const s of steps) {
  db.prepare(`INSERT INTO ai_runs (id, sheet_id, user_id, column_name, prompt, model, status, total_rows, run_if)
    VALUES (?,?,?,?,?,'test/priced','completed',5,?)`).run(uuid(), sid, uid, `${s.name} (Output)`, s.prompt, s.runIf)
}
db.prepare(`INSERT INTO formula_columns (id, user_id, sheet_id, column_name, formula, inputs, fill_status)
  VALUES (?,?,?,'Link','{{Fit (Output)}}','["Fit (Output)"]','done')`).run(uuid(), uid, sid)

const spec: Spec = { v: 1, inputs: ['Name', 'Link'], keys: [], steps }
const saved = insertSetup(uid, 'Rules', null, spec)
assert.ok('ok' in saved, JSON.stringify(saved))
const input = applyInputOf({ estimate_only: true }, 'v1')
if ('fail' in input) throw new Error(input.message)
const before = db.prepare('SELECT data FROM rows WHERE sheet_id = ? ORDER BY row_index').pluck().all(sid)
const out = await applySetup(uid, sid, saved.ok.id, input, { hasSecretsScope: true })
assert.ok('ok' in out && 'estimate' in out.ok, JSON.stringify(out))
const e = out.ok.estimate
const step = (n: string) => e.steps.find(s => s.column === `${n} (Output)`)!
await ok('every column carries on; Fit fills its 4 empty rows', () => {
  assert.deepEqual(e.steps.map(s => s.mode), ['again', 'again', 'again', 'again'], JSON.stringify(e.steps))
  assert.equal(step('Fit').rows, 4)
})
await ok('a rule reading what the setup changes (a formula following Fit, or Fit itself) counts the rows it kept out',
  () => {
    for (const n of ['Score', 'Rank']) {
      const s = step(n)
      assert.equal(s.rows, 4, `${n}: ${JSON.stringify(s)}`)
      assert.ok(s.high_usd! > 0 && s.row_most_usd! > 0, `${n}: ${JSON.stringify(s)}`)
    }
    const sum = ['Fit', 'Score', 'Rank'].reduce((n, c) => n + step(c).high_usd!, 0)
    assert.ok(e.high_usd >= sum, JSON.stringify(e))
  })
await ok('a rule reading only what the setup leaves alone keeps its rows out: nothing to run', () => {
  assert.equal(step('Calm').rows, 0, JSON.stringify(step('Calm')))
  assert.equal(step('Calm').high_usd, 0)
})
await ok('the estimate writes nothing', () => {
  assert.deepEqual(db.prepare('SELECT data FROM rows WHERE sheet_id = ? ORDER BY row_index').pluck().all(sid), before)
  assert.equal(db.prepare('SELECT COUNT(*) FROM setup_runs').pluck().get(), 0)
  assert.equal(db.prepare('SELECT COUNT(*) FROM ai_runs').pluck().get(), steps.length)
})
prices.close()
done()
