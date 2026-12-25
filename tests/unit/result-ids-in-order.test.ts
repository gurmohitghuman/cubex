// Every result a run stores gets a time-ordered id (lib/ordered-id.ts), as rows do. The ids are the key of
// ai_results and http_results: random ones put each new result on another page of a big table's index, and all those
// pages were written again at each checkpoint. Real runs through the worker loops, one row at a time, some rows
// failing: an AI column, an AI run filling several columns, a previewed row run start reuses, an HTTP API column, an
// enrichment and a waterfall. In the order the results went in, their ids only grow, and they have the shape of any
// id. So do the ids of the calls to treg in the ledger (enrichment_calls). OpenRouter and the API are stand-ins on
// 127.0.0.1 (tests/e2e/net-shim.cjs), treg the repo's mock (tests/mock-treg), stopped by its PID.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import http from 'node:http'
import { createRequire } from 'node:module'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import cookieParser from 'cookie-parser'
import express from 'express'
import { v4 as uuid } from 'uuid'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }

// Both answers in one: a chat completion for AI rows, JSON for HTTP rows; Bob's rows are refused.
const stand = http.createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', c => chunks.push(c))
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8')
    const refused = body.includes('Bob')
    res.writeHead(refused ? 400 : 200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(refused ? { error: { message: 'refused', code: 400 } } : {
      id: 'gen-1', object: 'chat.completion', created: 0, model: 'test/model', fit: 'yes',
      choices: [{ index: 0, message: { role: 'assistant', content: '{"Score":7}' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4, cost: 0 },
    }))
  })
})
await new Promise<void>(r => stand.listen(0, '127.0.0.1', r))
const port = (stand.address() as AddressInfo).port
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${port}/api/v1`
process.env.E2E_RECEIVER_PORT = String(port)
createRequire(import.meta.url)('../e2e/net-shim.cjs')

const tregPort = await new Promise<number>(resolve => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const p = (s.address() as AddressInfo).port
    s.close(() => resolve(p))
  })
})
const treg = spawn(process.execPath, ['tests/mock-treg/server.mjs', String(tregPort)], { stdio: 'ignore' })
process.on('exit', () => treg.kill())
process.env.TREG_BASE_URL = `http://127.0.0.1:${tregPort}`
for (;;) {
  try { if ((await fetch(`${process.env.TREG_BASE_URL}/health`)).ok) break } catch { /* not up yet */ }
  await new Promise(r => setTimeout(r, 50))
}

const { undoKit } = await import('./run-undo-kit')
const { signToken } = await import('../../server/src/lib/auth')
const { UUID_PATTERN } = await import('../../server/src/lib/constants')
const { encrypt } = await import('../../server/src/lib/crypto')
const { applyServerTimeouts } = await import('../../server/src/lib/server-timeouts')
const { PLACEHOLDER } = await import('../../server/src/lib/placeholder-cells')
const { computeInputHash, saveDraftPreview, upsertDraftConfig } = await import('../../server/src/lib/ai-drafts')
const { promotePreviewReuse } = await import('../../server/src/lib/ai-run-promote')
const { processAIRun } = await import('../../server/src/services/ai-runner')
const { processHTTPRun } = await import('../../server/src/services/http-runner')
const { saveTregToken } = await import('../../server/src/services/treg-key')
const enrichRoutes = (await import('../../server/src/routes/enrich-runs')).default
const waterfallRoutes = (await import('../../server/src/routes/waterfall')).default
const { db, uid, ok, done, idle, sheet } = undoKit('result-ids-in-order')
console.error = () => {}
db.prepare('INSERT INTO settings (id, user_id, openrouter_api_key_encrypted) VALUES (?,?,?)')
  .run(uuid(), uid, encrypt('sk-or-test'))
saveTregToken(uid, 'treg_mock_unit_team_key')
const queued: Array<[string, number]> = []
createRequire(path.resolve('server/src/queue.ts'))('sidequest').Sidequest.build = () => ({
  enqueue: async (...args: [string, number]) => { queued.push(args); return {} },
})
const app = express()
app.use(cookieParser(), express.json())
app.use('/api/enrich', enrichRoutes)
app.use('/api/waterfall', waterfallRoutes)
const server = app.listen(0)
applyServerTimeouts(server)

const NAMES = ['Ada', 'Bob', 'Cy', 'Bob', 'Dee', 'Eve', 'Fay', 'Gus']
const people = (filled: string[] = []) => sheet(NAMES.map((Name, i) => ({
  Name: `${Name} Stone`, Website: `c${i}.example`, ...Object.fromEntries(filled.map(c => [c, PLACEHOLDER])),
})), ['Name', 'Website', ...filled])
// A run's ids in the order its results went in: each above the one before, and above every earlier run's.
let last = ''
function inOrder(table: 'ai_results' | 'http_results', runId: string, statuses: string[]): void {
  const rows = db.prepare(`SELECT id, status FROM ${table} WHERE run_id = ? ORDER BY rowid`).all(runId) as
    Array<{ id: string; status: string }>
  assert.equal(rows.length, statuses.length)
  assert.deepEqual([...new Set(rows.map(r => r.status))].sort(), [...new Set(statuses)].sort())
  for (const { id, status } of rows) {
    assert.match(id, UUID_PATTERN)
    assert.ok(id > last, `a ${status} result's id ${id} is not above the one before it, ${last}`)
    last = id
  }
}
// The calls a run made to treg, in the ledger: the same.
function callsInOrder(runId: string): void {
  const ids = db.prepare('SELECT id FROM enrichment_calls WHERE run_id = ? ORDER BY rowid').pluck()
    .all(runId) as string[]
  assert.ok(ids.length >= NAMES.length, `${ids.length} calls`)
  for (const id of ids) assert.match(id, UUID_PATTERN)
  assert.deepEqual(ids, [...ids].sort(), 'the ledger\'s ids are not in the order its calls went in')
}
const mixed = NAMES.map(n => (n === 'Bob' ? 'failed' : 'completed'))
const aiRun = (sid: string, column: string, prompt: string, outputs: string | null, status = 'pending') => {
  const id = uuid()
  db.prepare(`INSERT INTO ai_runs (id,sheet_id,user_id,column_name,prompt,model,concurrency,status,total_rows,
    output_columns,status_column) VALUES (?,?,?,?,?,'test/model',1,?,?,?,?)`)
    .run(id, sid, uid, column, prompt, status, NAMES.length, outputs, outputs && column)
  return id
}

await ok('an AI column', async () => {
  const id = aiRun(people(['Fit']), 'Fit', 'Does /Name fit?', null)
  await processAIRun(id, 0)
  inOrder('ai_results', id, mixed)
})

await ok('an AI run filling several columns', async () => {
  const outputs = JSON.stringify([{ columnName: 'Score', type: 'number', description: '1-10' }])
  const id = aiRun(people(['Lead', 'Score']), 'Lead', 'Rate /Name', outputs)
  await processAIRun(id, 0)
  inOrder('ai_results', id, mixed)
})

await ok('previewed rows that run start reuses', () => {
  const sid = people(['Hi (Output)'])
  const config = { columnName: 'Hi', prompt: 'Greet /Name', systemPrompt: null, model: 'test/model', temperature: 0.7,
    useOpenRouterWebSearch: false, useWebFetch: false, maxChars: null, concurrency: 1 }
  const seen = NAMES.map((n, rowIndex) => ({ rowIndex, value: `Hi ${n}`,
    inputHash: computeInputHash(config.prompt, { Name: `${n} Stone` }, ['Name', 'Website', 'Hi (Output)']) }))
  saveDraftPreview(uid, sid, upsertDraftConfig(uid, sid, config, 0), seen, NAMES.length)
  const id = aiRun(sid, 'Hi (Output)', config.prompt, null)
  db.transaction(() => promotePreviewReuse({ runId: id, userId: uid, sheetId: sid, runConfig: config,
    outputColumn: 'Hi (Output)', targets: null })).immediate()
  inOrder('ai_results', id, NAMES.map(() => 'completed'))
})

await ok('an HTTP API column', async () => {
  const id = uuid()
  const config = { batchSize: 1, responseMapping: [{ jsonPath: '$.fit', columnName: 'Fit' }], requestConfig: {
    method: 'POST', url: `http://api.cubex-e2e.invalid:${port}/fit`, headers: {}, body: '{"n":"{{Name}}"}' } }
  db.prepare(`INSERT INTO http_runs (id,sheet_id,user_id,config,status,total_rows,master_column_name)
    VALUES (?,?,?,?,'pending',?,'Call')`).run(id, people(['Call', 'Fit']), uid, JSON.stringify(config), NAMES.length)
  await processHTTPRun(id, 0)
  inOrder('http_results', id, mixed)
})

const start = async (route: string, sid: string, body: unknown) => {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/${route}/sheets/${sid}/runs`,
    { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json',
      cookie: `cubex_session=${signToken({ userId: uid, sessionEpoch: 0 })}` } })
  const text = await res.text()
  assert.equal(res.status, 200, text)
  await idle(sid)
  await processHTTPRun(...queued.pop()!)
  const { runId } = JSON.parse(text) as { runId: string }
  const statuses = db.prepare('SELECT status FROM http_results WHERE run_id = ?').pluck().all(runId) as string[]
  return { runId, statuses }
}
await ok('an enrichment', async () => {
  const { runId, statuses } = await start('enrich', people(), {
    toolId: 'treg.people.email.find', preset: null, columnName: 'Work email', continueColumn: false,
    inputs: { full_name: { column: 'Name' }, domain: { column: 'Website' } }, cleanDomains: false, providerOrder: [],
    skipProviders: [], stopAtFirst: false, email: null, conditions: [], maxCostPerRowUsd: 0.05, spendLimitUsd: null,
    outputs: [{ key: 'email', path: '$.output.email', columnName: 'Email' }], rows: { mode: 'all', test: false },
    fresh: true })
  assert.equal(statuses.length, NAMES.length)
  inOrder('http_results', runId, statuses)
  callsInOrder(runId)
})

await ok('a waterfall', async () => {
  const { runId, statuses } = await start('waterfall', people(), {
    columnName: 'Found', resultType: 'email', fresh: true,
    inputs: [{ key: 'full_name', label: 'Full name', source: { column: 'Name' } },
      { key: 'domain', label: 'Company domain', source: { column: 'Website' } }],
    steps: [{ label: 'treg finder', choices: { kind: 'enrichment', toolId: 'treg.people.email.find' } }] })
  assert.equal(statuses.length, NAMES.length)
  inOrder('http_results', runId, statuses)
  callsInOrder(runId)
})

treg.kill()
for (const s of [server, stand]) { s.close(); s.closeAllConnections() }
done()
