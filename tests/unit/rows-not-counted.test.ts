// Checking the row limit on a sheet far from it, or the column limit as a run starts, never counts the sheet's rows
// (rowRoom, lib/sql-helpers.ts). A count reads an index entry for every row while the write lock is held: on 500,000
// rows it was most of an append's time. The statements of each are watched: append_rows, the grid's own rows, a
// webhook delivery, a list job sizing its rows, a setup saved without running, and the start of an HTTP API run, an AI
// run and one filling several columns (the column limit they check needs no row). OpenRouter is a stand-in on
// 127.0.0.1.
import assert from 'node:assert/strict'
import http from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import cookieParser from 'cookie-parser'
import express from 'express'
import { v4 as uuid } from 'uuid'

process.env.MAX_ROWS_PER_SHEET = '20'
const MODEL = 'test/model'
const stand = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ data: [{ id: MODEL, name: MODEL, pricing: { prompt: '0', completion: '0' } }] }))
})
await new Promise<void>(r => stand.listen(0, '127.0.0.1', r))
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${(stand.address() as AddressInfo).port}/api/v1`

const { undoKit } = await import('./run-undo-kit')
const { signToken } = await import('../../server/src/lib/auth')
const { encrypt } = await import('../../server/src/lib/crypto')
const { applyServerTimeouts } = await import('../../server/src/lib/server-timeouts')
const { countRows } = await import('../../server/src/lib/sql-helpers')
const { appendWebhookDelivery } = await import('../../server/src/lib/webhook-ingest')
const { parseRunRequest } = await import('../../server/src/routes/ai-run-parse')
const { startAiRun } = await import('../../server/src/services/ai-run-start')
const { saveHttpSetup } = await import('../../server/src/services/column-setup-save')
const { destRoom } = await import('../../server/src/services/enrich-list-room')
const { startHttpRun } = await import('../../server/src/services/http-run-start')
const { appendRows } = await import('../../server/src/services/rows-write')
const rowsRoutes = await import('../../server/src/routes/sheets-rows-mutate') as any

const { db, uid, ok, sheet, idle, done } = undoKit('rows-not-counted')
db.prepare('INSERT INTO settings (id, user_id, openrouter_api_key_encrypted) VALUES (?,?,?)')
  .run(uuid(), uid, encrypt('sk-or-test'))
// A start queues a job: none runs here.
createRequire(path.resolve('server/src/queue.ts'))('sidequest').Sidequest.build = () => ({ enqueue: async () => ({}) })

const app = express()
app.use(cookieParser(), express.json())
app.use('/api/sheets', rowsRoutes.default?.default ?? rowsRoutes.default)
const server = app.listen(0)
applyServerTimeouts(server)
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/sheets`
const cookie = `cubex_session=${signToken({ userId: uid, sessionEpoch: 0 })}`

const sid = sheet([{ Name: 'ada' }, { Name: 'bob' }, { Name: 'cy' }], ['Name', 'Webhook'])
// `work` goes through, and none of its statements counts a whole sheet.
async function uncounted(work: () => unknown): Promise<void> {
  const seen: string[] = []
  const prepare = db.prepare.bind(db)
  db.prepare = ((sql: string) => {
    seen.push(sql.replace(/\s+/g, ' ').trim())
    return prepare(sql)
  }) as typeof db.prepare
  try { await work() } finally { db.prepare = prepare as typeof db.prepare }
  assert.ok(seen.length > 0)
  assert.deepEqual(
    seen.filter(s => /^SELECT COUNT\(\*\)( AS \w+)? FROM rows WHERE sheet_id = \? AND user_id = \?$/i.test(s)), [])
}

await ok('append_rows', () => uncounted(() => assert.ok('ok' in appendRows(sid, uid, [{ Name: 'dee' }]))))

await ok("the grid's new rows; past the limit they are refused with how many fit", async () => {
  const add = (count: number) => fetch(`${base}/${sid}/rows`, { method: 'POST', body: JSON.stringify({ count }),
    headers: { cookie, 'content-type': 'application/json' } })
  await uncounted(async () => assert.equal((await add(2)).status, 200))
  const refused = await add(15)
  assert.equal(refused.status, 400)
  assert.match((await refused.json() as { error: string }).error, /You can add at most 14 /)
})

await ok('a webhook delivery', async () => {
  const id = uuid()
  db.prepare(`INSERT INTO webhook_sources (id,user_id,sheet_id,token_hash,raw_column_name)
    VALUES (?,?,?,'h','Webhook')`).run(id, uid, sid)
  const source = db.prepare('SELECT * FROM webhook_sources WHERE id = ?').get(id) as
    Parameters<typeof appendWebhookDelivery>[0]
  await uncounted(() => assert.ok(appendWebhookDelivery(source, [], {}, '{}', { tokenHash: 'h' }).ok))
})

await ok("a list job's destination, while the results wanted fit", () => uncounted(() => {
  assert.ok(destRoom(sid, uid, 5)!.room >= 5)
}))

const config = { requestConfig: { method: 'GET', url: 'https://api.example.test' }, responseMapping: [],
  previewSize: 1 }
await ok('a setup saved without running', () => uncounted(() => {
  const fill = { kind: 'http', mode: 'http', config, allowSecrets: 1, destSheetId: null, extracted: [] }
  assert.ok('ok' in saveHttpSetup(sid, uid, 'http', 'Api', [], fill as never, null))
}))

// A start looks once at the rows it fills (how many, and the last one).
await ok('the start of an HTTP API run, an AI run, and an AI run filling several columns', async () => {
  const starts = [
    () => startHttpRun(uid, { sheetId: sid, masterColumnName: 'Call', allowSecrets: true, config: config as never }),
    () => startAiRun(uid, parseRunRequest({ sheetId: sid, columnName: 'Hi', prompt: 'Greet /Name',
      model: MODEL }) as never),
    () => startAiRun(uid, parseRunRequest({ sheetId: sid, columnName: 'Lead', prompt: 'Rate /Name', model: MODEL,
      outputColumns: [{ columnName: 'Score', type: 'number', description: '1-10' }] }) as never),
  ]
  for (const start of starts) {
    await uncounted(async () => {
      const out = await start()
      assert.ok('ok' in out, JSON.stringify(out))
      await idle(sid)
    })
  }
})

assert.equal(countRows(sid, uid), 7)
for (const s of [server, stand]) { s.close(); s.closeAllConnections() }
done()
