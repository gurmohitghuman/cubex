// An AI run's result keeps what came back for its row, never a copy of the row it was made from: a sheet whose rows
// hold big cells (an API answer) grew by all of them again with every AI run. Real runs through the worker loop
// against a stand-in for OpenRouter on 127.0.0.1 (one column, several typed columns, a failed row in each), and a
// previewed row run start reuses: no result holds the big cell, anywhere, while the cells are written as before. A
// result from before that holds the copy still reads as it did.
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { v4 as uuid } from 'uuid'
import { passed } from './ends-on-its-own'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }

// Answers a structured run with its JSON, any other with a word; a prompt naming Bad Co is refused.
const server = http.createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', c => chunks.push(c))
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8')
    const refused = body.includes('Bad Co')
    res.writeHead(refused ? 400 : 200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(refused ? { error: { message: 'model refused', code: 400 } } : {
      id: 'gen-1', object: 'chat.completion', created: 0, model: 'test/model',
      choices: [{ index: 0, message: { role: 'assistant', content: body.includes('Rate') ? '{"Score":7}' : 'Good' },
        finish_reason: 'stop' }],
      usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4, cost: 0.0001 },
    }))
  })
})
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`

const { db } = await import('../../server/src/lib/db')
const { runMigrations } = await import('../../server/src/db/migrate')
const { encrypt } = await import('../../server/src/lib/crypto')
const { processAIRun } = await import('../../server/src/services/ai-runner')
const { getAiRunResults } = await import('../../server/src/services/run-status')
const { PLACEHOLDER } = await import('../../server/src/lib/placeholder-cells')
const { computeInputHash, saveDraftPreview, upsertDraftConfig } = await import('../../server/src/lib/ai-drafts')
const { promotePreviewReuse } = await import('../../server/src/lib/ai-run-promote')
runMigrations()
console.warn = () => {}

const MARK = 'only-in-the-sheet'
const BIG = `{"answer":"${MARK}${'x'.repeat(20_000)}"}`
const uid = uuid(), tid = uuid(), sid = uuid()
const FILLED = ['Fit (Output)', 'Lead (Status)', 'Score', 'Hi (Output)']
const columns = ['Name', 'API answer', ...FILLED]
db.prepare('INSERT INTO users (id,password_hash) VALUES (?,?)').run(uid, 'x')
db.prepare('INSERT INTO tables (id,user_id,name) VALUES (?,?,?)').run(tid, uid, 'T')
db.prepare('INSERT INTO settings (id, user_id, openrouter_api_key_encrypted) VALUES (?,?,?)')
  .run(uuid(), uid, encrypt('sk-or-test'))
db.prepare('INSERT INTO sheets (id,table_id,user_id,name,column_order) VALUES (?,?,?,?,?)')
  .run(sid, tid, uid, 'S', JSON.stringify(columns))
const rows = ['Acme', 'Bad Co'].map(Name => ({
  Name, 'API answer': BIG, ...Object.fromEntries(FILLED.map(c => [c, PLACEHOLDER])),
}))
for (const [i, data] of rows.entries()) {
  db.prepare('INSERT INTO rows (id,sheet_id,user_id,row_index,data) VALUES (?,?,?,?,?)')
    .run(uuid(), sid, uid, i, JSON.stringify(data))
}
const cells = (column: string) => db.prepare(`SELECT json_extract(data, ?) FROM rows WHERE sheet_id = ?
  ORDER BY row_index`).pluck().all(`$."${column}"`, sid) as string[]
const newRun = (column: string, prompt: string, outputs: string | null, status: string | null) => {
  const id = uuid()
  db.prepare(`INSERT INTO ai_runs (id, sheet_id, user_id, column_name, prompt, model, concurrency, status, total_rows,
    output_columns, status_column) VALUES (?,?,?,?,?,'test/model',1,'pending',2,?,?)`)
    .run(id, sid, uid, column, prompt, outputs, status)
  return id
}
// The run's results as [row, status], after a look at every column of each: none holds the row's big cell.
const kept = (runId: string) => {
  const results = db.prepare('SELECT * FROM ai_results WHERE run_id = ? ORDER BY row_index').all(runId) as any[]
  for (const r of results) {
    for (const [column, value] of Object.entries(r)) {
      assert.ok(!String(value ?? '').includes(MARK), `a ${r.status} result's ${column} holds a copy of the row's cells`)
    }
  }
  return results.map(r => [r.row_index, r.status])
}

const fit = newRun(FILLED[0], 'Does /Name fit?', null, null)
await processAIRun(fit, 0)
assert.deepEqual(kept(fit), [[0, 'completed'], [1, 'failed']])
assert.equal(cells(FILLED[0])[0], 'Good')
assert.match(cells(FILLED[0])[1], /^❌ Error: /)
console.log('ok   one column: a row that worked and one that failed keep no copy of the row')

const specs = JSON.stringify([{ columnName: 'Score', type: 'number', description: '1-10' }])
const lead = newRun(FILLED[1], 'Rate /Name', specs, FILLED[1])
await processAIRun(lead, 0)
assert.deepEqual(kept(lead), [[0, 'completed'], [1, 'failed']])
assert.deepEqual([cells('Score'), cells(FILLED[1])[0]], [['7', ''], '✅'])
console.log('ok   several typed columns: the same')

const config = { columnName: 'Hi', prompt: 'Greet /Name', systemPrompt: null, model: 'test/model', temperature: 0.7,
  useOpenRouterWebSearch: false, useWebFetch: false, maxChars: null, concurrency: 1 }
const seen = [{ rowIndex: 0, value: 'Hi Acme', inputHash: computeInputHash(config.prompt, rows[0], columns) }]
saveDraftPreview(uid, sid, upsertDraftConfig(uid, sid, config, 0), seen, 1)
const hi = newRun(FILLED[3], config.prompt, null, null)
const reused = db.transaction(() => promotePreviewReuse({ runId: hi, userId: uid, sheetId: sid, runConfig: config,
  outputColumn: FILLED[3], targets: null })).immediate()
assert.deepEqual([reused, kept(hi), cells(FILLED[3])[0]], [[0], [[0, 'completed']], 'Hi Acme'])
console.log('ok   a previewed row that run start reuses: the same')

db.prepare('UPDATE ai_results SET input_values = ? WHERE run_id = ?').run(JSON.stringify(rows[0]), fit)
const page = getAiRunResults(fit, uid, -1, 10)
assert.deepEqual(page?.results.map((r: any) => [r.row_index, r.status]), [[0, 'completed'], [1, 'failed']])
console.log('ok   a result from before, with its copy, reads as it did')

server.close()
server.closeAllConnections()
passed()
