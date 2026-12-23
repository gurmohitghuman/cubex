// How AI Generate and AI fix this (an HTTP API column's helpers) write a column or a saved key in a request: as
// {{name}}, the one form that is filled in everywhere. A /name isn't: in the URL path it is sent as written, and
// "/Company Name" stops at the space. Through the real routes, with a stand-in for OpenRouter on 127.0.0.1 that
// answers a request in the form the prompt asks for, and the real request builder (lib/http-request-build.ts) for
// what a row then sends. AI fix this shows the model references as they are, {{name}} and /key-name included, and
// still hides a Bearer token and an API key header.
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { v4 as uuid } from 'uuid'
import { normalizeHttpUrl, withQuery } from '../../client/src/components/http-modal/requestUrl'
import { passed } from './ends-on-its-own'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }

type Sent = { messages: Array<{ role: string; content: string }> }
let sent: Sent = { messages: [] }, reply = ''
const openrouter = http.createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', c => chunks.push(c))
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' })
    if (req.url?.endsWith('/models')) { res.end(JSON.stringify({ data: [] })); return }
    sent = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    res.end(JSON.stringify({ id: 'gen-1', object: 'chat.completion', created: 0, model: 'test/model',
      choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 40, completion_tokens: 50, cost: 0.001 } }))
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
const { buildRequest } = await import('../../server/src/lib/http-request-build')
const [generateRouter, troubleshootRouter] = await Promise.all(['http-ai-generate', 'http-ai-troubleshoot']
  .map(async name => (await import(`../../server/src/routes/${name}`)).default as express.Router))
runMigrations()

const uid = uuid(), tid = uuid(), sid = uuid()
db.prepare('INSERT INTO users (id,password_hash) VALUES (?,?)').run(uid, 'x')
db.prepare('INSERT INTO settings (id, user_id, openrouter_api_key_encrypted) VALUES (?,?,?)')
  .run(uuid(), uid, encrypt('test-key'))
db.prepare('INSERT INTO tables (id,user_id,name) VALUES (?,?,?)').run(tid, uid, 'T')
db.prepare(`INSERT INTO sheets (id,table_id,user_id,name,position,column_order,default_ai_model)
  VALUES (?,?,?,?,0,?,?)`).run(sid, tid, uid, 'S', JSON.stringify(['Domain', 'Company Name', 'Size {raw}']),
  'test/model')
db.prepare('INSERT INTO api_keys (id, user_id, name, key_type, key_value_encrypted) VALUES (?,?,?,?,?)')
  .run(uuid(), uid, 'apollo-key', 'bearer', encrypt('the-saved-key'))
// A saved key with a column's name: {{company_name}} reads the column.
db.prepare('INSERT INTO api_keys (id, user_id, name, key_type, key_value_encrypted) VALUES (?,?,?,?,?)')
  .run(uuid(), uid, 'company_name', 'bearer', encrypt('another'))

const app = express()
app.use(express.json(), (req, _res, next) => {
  Object.assign(req, { cookies: { [SESSION_COOKIE_NAME]: signToken({ userId: uid, sessionEpoch: 0 }) } }); next()
}, generateRouter, troubleshootRouter)
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const post = async (path: string, body: object) => {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sheetId: sid, ...body }) })
  assert.equal(res.status, 200, await res.clone().text())
  return await res.json() as Record<string, any>
}
const system = () => sent.messages[0].content

let failures = 0
async function check(label: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); console.log('ok  ', label) }
  catch (e) { failures++; console.log('FAIL', label, '\n ', (e as Error).message) }
}

// A request in one form of reference: a column in the path, the query and the body.
const written = (domain: string, company: string, key: string) => ({
  method: 'POST', endpointUrl: `https://api.example.com/companies/${domain}`,
  queryParams: [{ key: 'name', value: company }],
  headers: [{ key: 'X-For', value: domain }, { key: 'Authorization', value: `Bearer ${key}` }],
  body: `{"name": "${company}"}`, responseMapping: [{ jsonPath: '$.size', columnName: 'Size' }],
})
const row = { Domain: 'acme.com', 'Company Name': 'Acme Inc' }
// As the dialog sends it (client toServerConfig.ts): the query joined to the URL, the headers as a record.
const sends = (c: ReturnType<typeof written>) => buildRequest({
  method: 'POST', url: `${c.endpointUrl}?${c.queryParams.map(q => `${q.key}=${q.value}`).join('&')}`,
  headers: Object.fromEntries(c.headers.map(h => [h.key, h.value])), body: c.body,
}, { rowData: row, userId: uid, mode: 'live', allowSavedKeys: true, gone: [] })
const FILLED = { url: 'https://api.example.com/companies/acme.com?name=Acme Inc', forHeader: 'acme.com',
  key: 'Bearer the-saved-key', body: '{"name": "Acme Inc"}' }
const seen = (r: { url: string; headers: Record<string, string>; body?: string }) =>
  ({ url: decodeURI(r.url), forHeader: r.headers['X-For'], key: r.headers.Authorization, body: r.body })

reply = JSON.stringify(written('{{Domain}}', '{{Company Name}}', '{{apollo-key}}'))
const generated = await post('/generate-config', { goal: 'company size' })
await check('AI Generate asks for {{name}}, for columns and saved keys, and for no other form', () => {
  assert.match(system(), /\{\{Column name\}\}/)
  assert.match(system(), /\{\{key_name\}\}/)
  assert.doesNotMatch(system(), /\/columnName|\/apiKeyName|\/keyName|Never use \{column\} or \{\{column\}\}/)
})
await check('a saved key is for its own provider, and the answer names each one it reads, not a column', async () => {
  assert.match(system(), /only when the goal or docsUrl names it or its provider/)
  assert.deepEqual(generated.savedKeys, { names: ['apollo-key'], website: 'api.example.com' })
  reply = JSON.stringify({ ...written('{{Domain}}', '{{Company Name}}', 'YOUR_API_KEY'),
    headers: [{ key: 'X-A', value: '{{\tapollo-key}}' }, { key: 'X-B', value: '{{company_name}} {{nope}}' }] })
  assert.deepEqual((await post('/generate-config', { goal: 'size' })).savedKeys.names, ['apollo-key'])
  reply = JSON.stringify(written('{{Domain}}', '{{Company Name}}', 'YOUR_API_KEY'))
  assert.deepEqual((await post('/generate-config', { goal: 'size' })).savedKeys.names, [])
})
await check('a request written that way is filled in: path, query, header and body, a name with a space too',
  () => assert.deepEqual(seen(sends(generated.config)), FILLED))
await check('the form it asked for before is not (why it changed): the path and a name with a space stay as written',
  () => {
    const r = seen(sends(written('/Domain', '/Company Name', '/apollo-key')))
    assert.match(r.url, /companies\/+Domain\?name=\/Company Name$/)
    assert.equal(r.body, '{"name": "/Company Name"}')
  })

await check('a word after a {{name}} in the path is sent as written, whatever columns and keys are called', () => {
  const at = (path: string) => buildRequest({ method: 'GET', url: `https://api.example.com/${path}`, headers: {} },
    { rowData: { ...row, Employees: '250' }, userId: uid, mode: 'live', allowSavedKeys: true, gone: [] }).url
  assert.equal(at('c/{{Domain}}/employees'), 'https://api.example.com/c/acme.com/employees')
  assert.equal(at('c/{{Domain}}/apollo-key'), 'https://api.example.com/c/acme.com/apollo-key')
  assert.equal(at('c/{{Domain}}/{{Employees}}'), 'https://api.example.com/c/acme.com/250')
})
await check('a column whose name holds a brace goes to the model by its short name, which is filled in', async () => {
  reply = JSON.stringify(written('{{Domain}}', '{{Company Name}}', '{{apollo-key}}'))
  await post('/generate-config', { goal: 'company size', keyedColumn: 'Size {raw}' })
  const { availableColumns, keyedColumn } = JSON.parse(sent.messages[1].content)
  assert.deepEqual([availableColumns, keyedColumn], [['Domain', 'Company Name', 'size_raw'], 'size_raw'])
  const r = buildRequest({ method: 'GET', url: 'https://api.example.com/?s={{size_raw}}', headers: {} },
    { rowData: { 'Size {raw}': '40' }, userId: uid, mode: 'live', allowSavedKeys: false, gone: [] })
  assert.equal(r.url, 'https://api.example.com/?s=40')
})
await check('the dialog takes a {{name}} anywhere in the address, and joins the query after a name with a "?"', () => {
  assert.equal(normalizeHttpUrl('https://{{Store Name}}.example.com/x')?.protocol, 'https:')
  assert.equal(normalizeHttpUrl('{{Domain}}/about')?.protocol, 'https:')
  for (const bad of ['javascript:{{Domain}}', 'https://a b.example.com', '']) {
    assert.equal(normalizeHttpUrl(bad), null, bad)
  }
  assert.equal(withQuery('https://a.co/{{Any news?}}', 'q=1'), 'https://a.co/{{Any news?}}?q=1')
  assert.equal(withQuery('https://a.co/x?p={{Any news?}}', 'q=1'), 'https://a.co/x?p={{Any news?}}&q=1')
})

const header = async (key: string, value: string): Promise<string> => {
  reply = JSON.stringify({ ...written('{{Domain}}', '{{Company Name}}', '{{apollo-key}}'), explanation: 'Fixed.' })
  await post('/troubleshoot-config', { errorSamples: ['404'],
    currentConfig: { ...written('{{Domain}}', '{{Company Name}}', '{{apollo-key}}'), headers: [{ key, value }] } })
  return JSON.parse(sent.messages[1].content).currentConfig.headers[0].value
}
await check('AI fix this keeps references as they are, in either form', async () => {
  for (const v of ['Bearer {{apollo-key}}', 'Bearer {{Company Name}}', 'Bearer /apollo-key']) {
    assert.equal(await header('Authorization', v), v)
  }
  for (const v of ['{{apollo-key}}', '/apollo-key']) assert.equal(await header('X-Api-Key', v), v)
  assert.match(system(), /Write any reference you add as \{\{name\}\}/)
  assert.match(system(), /a \/name in the URL path is sent as written\. If one was meant as a column/)
})
await check('and still hides a Bearer token and an API key header, one next to a reference too', async () => {
  const key = ['live', 'abc123', 'def456'].join('_')
  assert.equal(await header('Authorization', `Bearer ${key}`), 'Bearer [KEY_1]')
  assert.equal(await header('Authorization', `Bearer {{name}}${key}`), 'Bearer [KEY_1]')
  assert.equal(await header('X-Api-Key', key), '[KEY_1]')
  assert.equal(await header('X-Api-Key', `${key}/name`), '[KEY_1]')
})

server.close(); openrouter.close()
server.closeAllConnections(); openrouter.closeAllConnections()
if (failures > 0) { console.error(`${failures} ai-http-references check(s) failed`); process.exit(1) }
passed()
