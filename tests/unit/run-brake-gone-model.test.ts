// A model OpenRouter has no provider for pauses an AI run after its first row (lib/run-breaker.ts aiAccountError):
// its 404 "No endpoints found" is the same for every row, so the run doesn't write ❌ into row after row or sit out
// the waits for an outage. Only that answer on the AI call: an AI call's 404 in other words and an HTTP API's 404 stay
// the row's own failure, and the run goes on. Through the real AI and HTTP API runners, with the brake as it runs in
// production (5 failures, 3 waits; the waits shortened), against one stand-in for OpenRouter and an API.
import assert from 'node:assert/strict'
import http from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { v4 as uuid } from 'uuid'
import { passed } from './ends-on-its-own'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }
process.env.RUN_BREAKER_FAILURES = '5'
process.env.RUN_BREAKER_WAITS = '3'
process.env.RUN_BREAKER_WAIT_MS = '100'   // waits of 0.1 s, 0.4 s and 0.9 s

// The stand-in. OpenRouter: an empty model list (not checked), and every call answers 404 with `aiWords`. The API:
// every request answers 404.
let aiWords = '', calls = 0, apiCalls = 0
const stand = http.createServer((req, res) => {
  req.resume()
  req.on('end', () => {
    res.writeHead(req.url?.endsWith('/models') ? 200 : 404, { 'content-type': 'application/json' })
    if (req.url?.endsWith('/models')) { res.end('{"data":[]}'); return }
    if (req.url?.endsWith('/chat/completions')) {
      calls++
      res.end(JSON.stringify({ error: { message: aiWords, code: 404 } }))
      return
    }
    apiCalls++
    res.end('{"error":"no such person"}')
  })
})
await new Promise<void>(r => stand.listen(0, '127.0.0.1', r))
const port = (stand.address() as AddressInfo).port
process.env.E2E_RECEIVER_PORT = String(port)
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${port}/api/v1`
createRequire(import.meta.url)('../e2e/net-shim.cjs')

const { db } = await import('../../server/src/lib/db')
const { runMigrations } = await import('../../server/src/db/migrate')
const { encrypt } = await import('../../server/src/lib/crypto')
const { processAIRun } = await import('../../server/src/services/ai-runner')
const { processHTTPRun } = await import('../../server/src/services/http-runner')
const { PLACEHOLDER } = await import('../../server/src/lib/placeholder-cells')
const { BrakeWaits } = await import('../../server/src/lib/run-brake-waits')
const { aiAccountError, brakeMessage } = await import('../../server/src/lib/run-breaker')
runMigrations()
console.warn = () => {}
console.error = () => {}
// The waits a run sits out, counted where the runner sits them.
let sat = 0
const sitOut = BrakeWaits.prototype.sit
BrakeWaits.prototype.sit = function (this: unknown, ...a: Parameters<typeof sitOut>) {
  sat++
  return sitOut.apply(this, a)
}

const uid = uuid(), tid = uuid(), OUT = 'Out'
db.prepare('INSERT INTO users (id,password_hash) VALUES (?,?)').run(uid, 'x')
db.prepare('INSERT INTO tables (id,user_id,name) VALUES (?,?,?)').run(tid, uid, 'T')
db.prepare('INSERT INTO settings (id, user_id, openrouter_api_key_encrypted) VALUES (?,?,?)')
  .run(uuid(), uid, encrypt('sk-or-test'))
const sheetOf = (n: number) => {
  const sid = uuid()
  db.prepare('INSERT INTO sheets (id,table_id,user_id,name,column_order) VALUES (?,?,?,?,?)')
    .run(sid, tid, uid, `S-${sid.slice(0, 6)}`, JSON.stringify(['name', OUT]))
  for (let i = 0; i < n; i++) {
    db.prepare('INSERT INTO rows (id,sheet_id,user_id,row_index,data) VALUES (?,?,?,?,?)')
      .run(uuid(), sid, uid, i, JSON.stringify({ name: `N${i}`, [OUT]: PLACEHOLDER }))
  }
  return sid
}
const aiRunOf = (n: number) => {
  const sid = sheetOf(n), runId = uuid()
  db.prepare(`INSERT INTO ai_runs (id, sheet_id, user_id, column_name, prompt, model, concurrency, status, total_rows)
    VALUES (?,?,?,?,'Say hi to /name','test/model',1,'pending',?)`).run(runId, sid, uid, OUT, n)
  return { sid, runId }
}
const cells = (sid: string) => db.prepare(`SELECT json_extract(data, ?) FROM rows WHERE sheet_id = ?
  ORDER BY row_index`).pluck().all(`$."${OUT}"`, sid) as string[]
const count = (sid: string, f: (v: string) => boolean) => cells(sid).filter(f).length
const failed = (v: string) => v.startsWith('❌')
const runRow = (table: 'ai_runs' | 'http_runs', id: string) => db.prepare(`SELECT status, pause_reason, error_message
  FROM ${table} WHERE id = ?`).get(id) as { status: string; pause_reason: string | null; error_message: string | null }

// The reviewer's case: 30 rows on a model with no provider. One call, one ❌, no wait; the rest stay ⏳.
{
  aiWords = 'No endpoints found for test/model.'; calls = 0; sat = 0
  const { sid, runId } = aiRunOf(30)
  await processAIRun(runId, 0)
  const r = runRow('ai_runs', runId)
  assert.equal(r.status, 'paused')
  assert.equal(r.pause_reason, 'provider_errors')
  assert.match(r.error_message ?? '', /^OpenRouter has no provider that runs this model with the run's settings/)
  assert.match(r.error_message ?? '', /Pick another model for the column and run it again\. Last error: .*No endpoints/)
  assert.equal(calls, 1)
  assert.equal(sat, 0, 'no wait')
  assert.equal(count(sid, failed), 1)
  assert.equal(count(sid, v => v === PLACEHOLDER), 29)
  console.log('ok   a model with no provider pauses the run after one row, saying to pick another model')
}

// An AI call's 404 in other words is about its row: every row runs, and the run doesn't pause for it.
{
  aiWords = 'Not Found'; calls = 0; sat = 0
  const { sid, runId } = aiRunOf(6)
  await processAIRun(runId, 0)
  assert.equal(runRow('ai_runs', runId).status, 'completed')
  assert.equal(calls, 6)
  assert.equal(count(sid, failed), 6)
  console.log('ok   an AI call\'s 404 without those words fails its own row; the run goes on')
}

// An HTTP API's 404 (no such record) is about its row, on a host and headers that are the same for every row.
{
  apiCalls = 0; sat = 0
  const sid = sheetOf(8), runId = uuid()
  const config = { requestConfig: { method: 'GET', url: `http://api.cubex-e2e.invalid:${port}/people/{{name}}`,
    headers: { 'X-Key': 'fixed' } }, responseMapping: [], previewSize: 1, batchSize: 1, retries: 0 }
  db.prepare(`INSERT INTO http_runs (id,sheet_id,user_id,config,status,master_column_name,total_rows)
    VALUES (?,?,?,?,'pending',?,?)`).run(runId, sid, uid, JSON.stringify(config), OUT, 8)
  await processHTTPRun(runId, 0)
  assert.equal(runRow('http_runs', runId).status, 'completed')
  assert.equal(apiCalls, 8)
  assert.equal(count(sid, failed), 8)
  assert.equal(sat, 0)
  console.log('ok   an HTTP API\'s 404 fails its own row; the run goes on')
}

// By the status and OpenRouter's own words together: neither alone.
assert.equal(aiAccountError({ status: 404 }, '404 No endpoints found for test/model.'), 'model')
assert.equal(aiAccountError({ status: 404 }, '404 No endpoints found that support tool use.'), 'model')
assert.equal(aiAccountError({ status: 404 }, '404 Not Found'), null)
assert.equal(aiAccountError(new Error('its reply: "No endpoints found"'), 'its reply: "No endpoints found"'), null)
assert.equal(aiAccountError({ status: 401 }, '401 No auth credentials found'), 'key')
const gone = { rows: 1, last: 'x', account: true, model: true }
assert.match(brakeMessage(gone, true), /, so this auto-run stopped\. Pick another model/)
console.log('ok   a model with no provider: by status 404 and "No endpoints found" together')

stand.close()
console.log('run-brake-gone-model: all assertions passed')
passed()
