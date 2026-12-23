// The AI helpers that write something once (a formula or an "Only run if" rule from plain words, AI Generate and AI fix
// this for an HTTP API column) through their real services and routes, against a stand-in for OpenRouter on 127.0.0.1
// (services/ai-writer-call.ts). A model that thinks before it answers has an AI column's room, so it has some left to
// answer with; one that doesn't is asked for what the answer needs, so an account with few credits or a model with a
// small window still answers. An answer that ran out of room isn't paid for twice, a second try stops at the token's
// spend cap, and everything a helper does ends before the app stops waiting for it.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { v4 as uuid } from 'uuid'
import { passed } from './ends-on-its-own'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }

const MODEL = 'test/thinker', PLAIN = 'test/plain', NEVER = 'test/never', THINKING = 3_000
const LISTED = [{ id: MODEL, supported_parameters: ['temperature', 'reasoning'] },
  { id: PLAIN, supported_parameters: ['temperature', 'max_tokens'] }]
const sent: Array<{ model: string; max_tokens: number; temperature?: number }> = []
let reply = ''
// The most tokens the account can pay for (OpenRouter refuses a call that asks for more), and a wait before the
// answer's text, once its headers are out.
let affords = Infinity, bodyAfterMs = 0
// What it answers in place of all that: an HTTP status and body.
let instead: { status: number; body: string } | null = null
const openrouter = http.createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', c => chunks.push(c))
  req.on('end', () => {
    if (req.url?.endsWith('/models')) { res.end(JSON.stringify({ data: LISTED })); return }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string; max_tokens: number }
    sent.push(body)
    if (instead) {
      res.writeHead(instead.status, { 'content-type': 'application/json' }); res.end(instead.body); return
    }
    if (body.max_tokens > affords) {
      res.writeHead(402, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { code: 402, message: 'This request requires more credits, or fewer max_tokens. '
        + `You requested up to ${body.max_tokens} tokens, but can only afford ${affords}.` } }))
      return
    }
    const room = body.model === PLAIN || (body.model === MODEL && body.max_tokens > THINKING)
    res.writeHead(200, { 'content-type': 'application/json' }); res.flushHeaders()
    setTimeout(() => res.end(JSON.stringify({
      id: 'gen-1', object: 'chat.completion', created: 0, model: body.model,
      choices: [{ index: 0, message: { role: 'assistant', content: room ? reply : null },
        finish_reason: room ? 'stop' : 'length' }],
      usage: { prompt_tokens: 40, completion_tokens: Math.min(body.max_tokens, THINKING + 50), cost: 0.02 },
    })), bodyAfterMs)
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
const { aiMaxTokens, AI_HELPER_LIMIT_MS } = await import('../../server/src/lib/constants-ai')
const { runAs } = await import('../../server/src/lib/actor')
const { getOpenRouterClient } = await import('../../server/src/services/openrouter')
const { askWriterModel, helperClock, maySecondTry, noAnswer } = await import('../../server/src/services/ai-writer-call')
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

const config = { method: 'GET', endpointUrl: 'https://api.example.com/v1?domain=/domain', queryParams: [], headers: [],
  body: '', responseMapping: [{ jsonPath: '$.size', columnName: 'Size' }] }
// Each helper: what the model replies, its call, and what it needs on a model that doesn't think first.
type Out = { ok: boolean; value?: unknown; message?: string }
const service = async (out: Promise<any>, value: (ok: any) => unknown): Promise<Out> => {
  const r = await out
  return 'ok' in r ? { ok: true, value: value(r.ok) } : { ok: false, message: r.message }
}
const route = async (out: ReturnType<typeof post>, value: (json: any) => unknown): Promise<Out> => {
  const { status, json } = await out
  return status === 200 ? { ok: true, value: value(json) } : { ok: false, message: json.error }
}
interface Helper { name: string; says: string; gives: string; plain: number; tries: string; run: () => Promise<Out> }
const HELPERS: Helper[] = [
  { name: 'a formula from plain words', says: '{{Name}}.toUpperCase()', plain: 600, gives: '{{Name}}.toUpperCase()',
    tries: 'write the formula yourself',
    run: () => service(writeFormula(uid, sid, 'the name in capitals'), ok => ok.formula) },
  { name: 'an "Only run if" rule from plain words', says: '{{Name}} is "Ada"', plain: 400, gives: '{{Name}} is "Ada"',
    tries: 'write the rule yourself',
    run: () => service(generateRule(uid, sid, 'the name is Ada'), ok => ok.check.rule) },
  { name: 'AI Generate', says: JSON.stringify({ ...config, connectionName: 'Sizes', notes: 'Looks up the size.' }),
    plain: 2000, gives: config.endpointUrl, tries: 'fill in the request yourself',
    run: () => route(post('/generate-config', { goal: 'company size' }), json => json.config.endpointUrl) },
  { name: 'AI fix this', says: JSON.stringify({ ...config, explanation: 'Fixed the path.' }), plain: 1500,
    gives: 'Fixed the path.', tries: 'fill in the request yourself',
    run: () => route(post('/troubleshoot-config', { currentConfig: config, errorSamples: ['404'] }),
      json => json.explanation) },
]

let failures = 0
async function check(label: string, fn: () => void | Promise<void>): Promise<void> {
  sent.length = 0; affords = Infinity; bodyAfterMs = 0; instead = null
  try { await fn(); console.log('ok  ', label) }
  catch (e) { failures++; console.log('FAIL', label, (e as Error).message, 'sent:', JSON.stringify(rooms())) }
}
const useModel = (model: string) => db.prepare('UPDATE sheets SET default_ai_model = ? WHERE id = ?').run(model, sid)
const rooms = () => sent.map(b => b.max_tokens)

for (const h of HELPERS) {
  await check(`${h.name}: a model that thinks first answers from its first call`, async () => {
    useModel(MODEL); reply = h.says
    assert.deepEqual(await h.run(), { ok: true, value: h.gives })
    assert.deepEqual(rooms(), [aiMaxTokens(null)])
  })
  await check(`${h.name}: one that doesn't is asked for what the answer needs, so few credits are enough`, async () => {
    useModel(PLAIN); reply = h.says; affords = 3_333
    assert.deepEqual(await h.run(), { ok: true, value: h.gives })
    assert.deepEqual(rooms(), [h.plain])
  })
  if (h.says.startsWith('{"')) { // the two that answer in JSON
    await check(`${h.name}: an answer after the model's thinking, sent along by the provider, is read`, async () => {
      useModel(MODEL)
      reply = 'Mapping: we need jsonPath. In {{Name}} we\'d put "it\'s {a}". Draft: '
        + `{"endpointUrl": "https://draft.example", "explanation": "Draft."}\nThus, final answer.${h.says}`
      assert.deepEqual(await h.run(), { ok: true, value: h.gives })
    })
    await check(`${h.name}: a draft in a reply the model didn't finish isn't its answer`, async () => {
      useModel(MODEL)
      const endings = { length: /used all its room/, content_filter: /could not parse|unparseable/ }
      for (const [finish, says] of Object.entries(endings)) {
        const content = `Mapping: a draft: ${h.says} But the path`
        instead = { status: 200, body: JSON.stringify({ choices: [{ message: { content }, finish_reason: finish }] }) }
        const { ok, message } = await h.run()
        assert.ok(!ok, finish); assert.match(message!, says)
      }
    })
  }
  await check(`${h.name}: a refused call says why, in OpenRouter's words`, async () => {
    useModel(MODEL); affords = 3_333
    const { ok, message } = await h.run()
    assert.ok(!ok); assert.match(message!, /^test\/thinker didn't answer \(402 This request requires more credits/)
    assert.ok(message!.endsWith(`Try again, or ${h.tries}.`), message)
  })
  await check(`${h.name}: an answer that ran out of room is paid for once, and says so`, async () => {
    useModel(NEVER)
    const { ok, message } = await h.run()
    assert.ok(!ok); assert.match(message!, /^test\/never used all its room before it finished an answer\./)
    assert.ok(message!.endsWith(`pick another one in Settings → AI, or ${h.tries}.`), message)
    assert.equal(sent.length, 1)
  })
}

await check('a second try stops at the token\'s spend cap, which the first one reached', async () => {
  const token = uuid()
  db.prepare(`INSERT INTO access_tokens (id, user_id, name, token_hash, token_prefix, scopes, spend_cap_micro)
    VALUES (?,?,?,?,?,?,?)`).run(token, uid, 'agent', 'h', 'p', '["run"]', 10_000)
  useModel(PLAIN); reply = '{{Nope}}'
  for (const write of [writeFormula, generateRule]) {
    sent.length = 0
    const out = await runAs({ via: 'api', tokenId: token, tokenName: 'agent' }, () => write(uid, sid, 'x'))
    assert.equal(sent.length, 1); assert.ok('fail' in out && out.fail === 'forbidden', JSON.stringify(out))
    assert.match(out.message, /reached its \$0\.\d+ spend cap/)
    db.prepare('UPDATE access_tokens SET spend_cap_micro = spend_cap_micro + 20000 WHERE id = ?').run(token)
  }
  sent.length = 0
  await writeFormula(uid, sid, 'x')
  assert.equal(sent.length, 2, 'without a cap it is asked again')
})
await check('the time limit covers a slow answer whose headers came at once, and says it took too long', async () => {
  bodyAfterMs = 1_500; reply = 'x'
  const clock = helperClock(200), started = performance.now()
  const error = await askWriterModel(await getOpenRouterClient(uid), { userId: uid, sheetId: sid, model: PLAIN,
    system: 's', user: 'u', temperature: 0, answerTokens: 10 }, clock).then(() => null, e => e as Error)
  assert.ok(error, 'it answered'); assert.ok(performance.now() - started < 1_300, 'it waited for the answer')
  assert.equal(noAnswer(PLAIN, error, clock), 'test/plain didn\'t answer (it took longer than 3 minutes).')
})
await check('the reason is OpenRouter\'s own: its 408, an error inside a 200 (recorded), an error page', async () => {
  useModel(PLAIN)
  const says = async (status: number, body: string) => {
    instead = { status, body }; sent.length = 0
    const out = await writeFormula(uid, sid, 'x')
    assert.equal(sent.length, 1)
    return 'fail' in out ? out.message : 'it answered'
  }
  assert.match(await says(408, '{"error": {"code": 408, "message": "Your request timed out"}}'),
    /didn't answer \(408 Your request timed out\)\./)
  const spent = () => db.prepare("SELECT COUNT(*) FROM run_usage WHERE mode = 'assist'").pluck().get() as number
  const before = spent()
  const failed = { choices: [{ error: { code: 502, message: 'Provider went away' }, message: { content: '' },
    finish_reason: 'error' }], usage: { cost: 0.02 } }
  assert.match(await says(200, JSON.stringify(failed)), /didn't answer \(Provider went away\)\./)
  assert.equal(spent(), before + 1)
  assert.match(await says(502, '<html><head><title>502 Bad Gateway</title></head><body></body></html>'),
    /didn't answer \(502 502 Bad Gateway\)\./)
})
await check('no second try once half the time is gone', async () => {
  const clock = helperClock(200)
  assert.equal(maySecondTry(uid, clock), true)
  await new Promise(r => setTimeout(r, 130))
  assert.equal(maySecondTry(uid, clock), false)
})
await check('the app waits longer than the server\'s limit, for each of the four', () => {
  assert.ok(AI_HELPER_TIMEOUT_MS > AI_HELPER_LIMIT_MS)
  const calls = ['ai-http', 'formula', 'run-conditions']
    .map(f => fs.readFileSync(new URL(`../../client/src/utils/api/${f}.ts`, import.meta.url), 'utf8')).join('\n')
  for (const path of ['/http/generate-config', '/http/troubleshoot-config', '/formula-columns/write', '/generate`']) {
    const line = calls.split('\n').find(l => l.includes('api.post') && l.includes(path)) ?? ''
    assert.match(line, /timeout: AI_HELPER_TIMEOUT_MS/, path)
  }
})

server.close(); openrouter.close()
server.closeAllConnections(); openrouter.closeAllConnections()
if (failures > 0) { console.error(`${failures} ai-helper-room check(s) failed`); process.exit(1) }
passed()
