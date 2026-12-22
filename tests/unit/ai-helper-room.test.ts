// The AI helpers that write something once (a formula or an "Only run if" rule from plain words, AI Generate and AI fix
// this for an HTTP API column) send an AI column's max_tokens (lib/constants-ai.ts aiMaxTokens), so a model that thinks
// before it answers has room to answer: at 400 to 2,000 it could spend it all thinking and send no reply. Through the
// real services and routes, against a stand-in for OpenRouter on 127.0.0.1 whose model thinks for THINKING tokens
// first: with fewer it answers as such models do, finish_reason "length" and no content. The app waits longer than the
// server does, so a slow answer that was paid for is shown.
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { v4 as uuid } from 'uuid'
import { passed } from './ends-on-its-own'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }

const MODEL = 'test/thinker', THINKING = 3_000
const sent: Array<{ max_tokens: number; temperature?: number }> = []
let reply = ''
const openrouter = http.createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', c => chunks.push(c))
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' })
    if (req.url?.endsWith('/models')) { res.end(JSON.stringify({ data: [] })); return }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { max_tokens: number }
    sent.push(body)
    const room = body.max_tokens > THINKING
    res.end(JSON.stringify({
      id: 'gen-1', object: 'chat.completion', created: 0, model: MODEL,
      choices: [{ index: 0, message: { role: 'assistant', content: room ? reply : null },
        finish_reason: room ? 'stop' : 'length' }],
      usage: { prompt_tokens: 40, completion_tokens: Math.min(body.max_tokens, THINKING + 50), cost: 0.001 },
    }))
  })
})
openrouter.listen(0, '127.0.0.1')
await once(openrouter, 'listening')
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${(openrouter.address() as AddressInfo).port}/api/v1`

const { db } = await import('../../server/src/lib/db')
const { runMigrations } = await import('../../server/src/db/migrate')
const { encrypt } = await import('../../server/src/lib/crypto')
const { signToken } = await import('../../server/src/lib/auth')
const { SESSION_COOKIE_NAME } = await import('../../server/src/lib/cookie')
const { aiMaxTokens, AI_REQUEST_TIMEOUT_MS } = await import('../../server/src/lib/constants')
const { writeFormula } = await import('../../server/src/services/formula-ai')
const { generateRule } = await import('../../server/src/services/run-condition-ai')
const { AI_HELPER_TIMEOUT_MS } = await import('../../client/src/lib/constants')
const [generateRouter, troubleshootRouter] = await Promise.all(['http-ai-generate', 'http-ai-troubleshoot']
  .map(async name => (await import(`../../server/src/routes/${name}`)).default as express.Router))
runMigrations()

const uid = uuid(), tid = uuid(), sid = uuid()
db.prepare('INSERT INTO users (id,password_hash) VALUES (?,?)').run(uid, 'x')
db.prepare('INSERT INTO settings (id, user_id, openrouter_api_key_encrypted) VALUES (?,?,?)')
  .run(uuid(), uid, encrypt('test-key'))
db.prepare('INSERT INTO tables (id,user_id,name) VALUES (?,?,?)').run(tid, uid, 'T')
db.prepare(`INSERT INTO sheets (id,table_id,user_id,name,position,column_order,default_ai_model)
  VALUES (?,?,?,?,0,?,?)`).run(sid, tid, uid, 'S', JSON.stringify(['Name', 'Domain']), MODEL)
db.prepare('INSERT INTO rows (id,sheet_id,user_id,row_index,data) VALUES (?,?,?,?,?)')
  .run(uuid(), sid, uid, 0, JSON.stringify({ Name: 'Ada', Domain: 'acme.com' }))

const app = express()
app.use(express.json(), (req, _res, next) => {
  Object.assign(req, { cookies: { [SESSION_COOKIE_NAME]: signToken({ userId: uid, sessionEpoch: 0 }) } }); next()
}, generateRouter, troubleshootRouter)
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const post = async (path: string, body: object) => {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sheetId: sid, ...body }) })
  return { status: res.status, json: await res.json() as Record<string, any> }
}

let failures = 0
// Each helper answers from its first call, with an AI column's room.
async function check(label: string, answer: string, fn: () => Promise<void>): Promise<void> {
  reply = answer; sent.length = 0
  try {
    await fn()
    assert.deepEqual(sent.map(b => b.max_tokens), [aiMaxTokens(null)], 'one call, with room to think and answer')
    console.log('ok  ', label)
  } catch (e) {
    failures++
    console.log('FAIL', label, (e as Error).message, 'max_tokens sent:', JSON.stringify(sent.map(b => b.max_tokens)))
  }
}

await check('a formula from plain words', '{{Name}}.toUpperCase()', async () => {
  const out = await writeFormula(uid, sid, 'the name in capitals')
  assert.ok('ok' in out, JSON.stringify(out))
  assert.equal(out.ok.formula, '{{Name}}.toUpperCase()')
})
await check('an "Only run if" rule from plain words', '{{Name}} is "Ada"', async () => {
  const out = await generateRule(uid, sid, 'the name is Ada')
  assert.ok('ok' in out, JSON.stringify(out))
  assert.equal(out.ok.check.rule, '{{Name}} is "Ada"')
})
const config = { method: 'GET', endpointUrl: 'https://api.example.com/v1?domain=/domain', queryParams: [], headers: [],
  body: '', responseMapping: [{ jsonPath: '$.size', columnName: 'Size' }] }
await check('AI Generate', JSON.stringify({ ...config, connectionName: 'Sizes', notes: 'Looks up the size.' }),
  async () => {
    const { status, json } = await post('/generate-config', { goal: 'company size' })
    assert.equal(status, 200, JSON.stringify(json))
    assert.equal(json.config.endpointUrl, config.endpointUrl)
  })
await check('AI fix this', JSON.stringify({ ...config, explanation: 'Fixed the path.' }), async () => {
  const { status, json } = await post('/troubleshoot-config', { currentConfig: config, errorSamples: ['404'] })
  assert.equal(status, 200, JSON.stringify(json))
  assert.equal(json.explanation, 'Fixed the path.')
})

if (AI_HELPER_TIMEOUT_MS > AI_REQUEST_TIMEOUT_MS) console.log('ok   the app waits longer than the server does')
else { failures++; console.log('FAIL the app gives up before the server does') }

server.close(); openrouter.close()
server.closeAllConnections(); openrouter.closeAllConnections()
if (failures > 0) { console.error(`${failures} ai-helper-room check(s) failed`); process.exit(1) }
passed()
