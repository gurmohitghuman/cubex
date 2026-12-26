// Over 200 lines: one server through the real chain, each part another way a request arrives.
// The deadline on receiving each request (lib/request-deadline.ts), through index.ts's middleware and the real
// routes on a real socket, with the deadline at 1 s and uploads at 50 KB/s. A body sent slowly to sign-in, which
// needs no account, or to a signed-in JSON route with a large declared size gets 408 and the server hangs up at the
// deadline; a route that answered before reading the body hangs up then too; a client still sending when its 408
// comes reads it and isn't reset, and is hung up once it stops. A CSV upload, through an upload link
// and in the app, gets longer by its size: a 100 KB file sent over 1.5 s is imported, and one sent slower is cut
// off at its own deadline, leaving nothing behind. An answer that takes longer than the deadline, once the request
// is all in, isn't cut off. A request pipelined behind another's answer, its body never sent, is hung up at its
// deadline without a 408 landing inside that answer. Node's requestTimeout is the backstop past the longest deadline.
// Each client has a connection of its own and mostly waits, so the parts run side by side.
import type { AddressInfo } from 'node:net'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'

// Read when the modules load, so before the imports below.
process.env.REQUEST_BODY_TIMEOUT_MS = '1000'
process.env.UPLOAD_MIN_KB_PER_SECOND = '50'
const express = (await import('express')).default
const { v4: uuid } = await import('uuid')
const { db } = await import('../../server/src/lib/db')
const { runMigrations } = await import('../../server/src/db/migrate')
const { signToken } = await import('../../server/src/lib/auth')
const { createFileLink } = await import('../../server/src/lib/file-links')
const { prepareUploadDir, UPLOAD_DIR } = await import('../../server/src/lib/uploads')
const { MAX_CSV_UPLOAD_BYTES } = await import('../../server/src/lib/constants')
const { HTTP_HEADERS_TIMEOUT_MS, HTTP_REQUEST_TIMEOUT_MS } = await import('../../server/src/lib/constants-server')
const { applyServerTimeouts } = await import('../../server/src/lib/server-timeouts')
const { applyServerMiddleware } = await import('../../server/src/lib/server-middleware')
const { requestDeadline, receiveBackstopMs, uploadDeadlineMs } = await import('../../server/src/lib/request-deadline')

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }
runMigrations()
prepareUploadDir()

let failures = 0
function check(label: string, cond: boolean, detail?: unknown) {
  if (cond) console.log('ok  ', label)
  else { failures++; console.log('FAIL', label, detail === undefined ? '' : JSON.stringify(detail)) }
}

const uid = uuid(), tid = uuid(), tokenId = uuid()
db.prepare('INSERT INTO users (id, password_hash) VALUES (?, ?)').run(uid, 'x')
db.prepare('INSERT INTO tables (id, user_id, name) VALUES (?, ?, ?)').run(tid, uid, 'T')
db.prepare('INSERT INTO access_tokens (id,user_id,name,token_hash,token_prefix,scopes) VALUES (?,?,?,?,?,?)')
  .run(tokenId, uid, 'agent', crypto.randomBytes(32).toString('hex'), 'cubex_pat_x', 'read,write')
const sheet = () => {
  const id = uuid()
  db.prepare('INSERT INTO sheets (id, table_id, user_id, name, column_order) VALUES (?, ?, ?, ?, ?)')
    .run(id, tid, uid, `S_${id.slice(0, 8)}`, '[]')
  return id
}
const rows = (sheetId: string) => db.prepare('SELECT count(*) FROM rows WHERE sheet_id = ?').pluck().get(sheetId)
const uploadLink = (sheetId: string) =>
  createFileLink({ userId: uid, tokenId, sheetId, kind: 'upload', options: {} }).token
const leftovers = () => fs.readdirSync(UPLOAD_DIR).length

// As index.ts: the deadline first, then the global middleware and parsers, then the routes.
const app = express()
app.use(requestDeadline)
applyServerMiddleware(app, { isProduction: false })
app.use('/api/files', (await import('../../server/src/routes/file-links')).default)
app.use('/api/auth', (await import('../../server/src/routes/auth')).default)
app.use('/api/sheets', (await import('../../server/src/routes/sheets-csv-import')).default)
// Answers for 1.5 s, as a run's progress stream goes on: once its body is read (the global JSON parser), and
// under a prefix the global parsers skip, with nothing reading the body (it is all in, but never consumed).
const slowAnswer = (_req: unknown, res: import('express').Response) => {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': 31 })
  let n = 0
  const tick = setInterval(() => {
    res.write(n ? ',1' : '[1')
    if (++n === 15) { clearInterval(tick); res.end(']') }
  }, 100)
}
app.post('/api/slow-answer', slowAnswer)
// Records each request that got to it, its body all read.
const reached: unknown[] = []
app.post('/api/late', (req, res) => { reached.push(req.body); res.json({ ok: true }) })
app.post('/api/files/slow-answer', slowAnswer)
app.use(['/api', '/mcp'], (_req, res) => { res.status(404).json({ error: 'Not found' }) })
const server = app.listen(0, '127.0.0.1')
applyServerTimeouts(server, receiveBackstopMs())
await new Promise(r => server.once('listening', r))
const port = (server.address() as AddressInfo).port
const cookie = `cubex_session=${signToken({ userId: uid, sessionEpoch: 0 })}`

// How long this process was held in all: a busy machine holds the server's deadline, one of its timers, and what
// follows it back as long, so a hang-up is allowed that much more. Only beats over 20 ms late count: Windows' clock
// makes every timer up to 16 ms late, which would add up here to seconds, while a deadline is late by it only once.
let late = 0
let beat = Date.now()
setInterval(() => {
  const by = Date.now() - beat - 50
  if (by > 20) late += by
  beat = Date.now()
}, 50).unref()

// A request on a raw socket, its body sent `chunk` bytes every `everyMs`. Unless `close`, it asks to keep the
// connection open, so it ends only when the server hangs up. With `lingerMs`, it goes on sending that long after
// the answer comes, server hung up or not, then ends its side. status: the answer's (0 if none); ms: from the
// headers to the hang-up; gaveUp: the server hadn't hung up after 8 s, so the test did; late: how long the process was
// held meanwhile; reset: the server reset the connection.
type Sent = { status: number; ms: number; gaveUp: boolean; late: number; sent: number; body: string; reset: boolean }
function send(method: string, path: string, body: Buffer, o: { chunk: number; everyMs: number; close?: boolean;
  headers?: Record<string, string>; lingerMs?: number }): Promise<Sent> {
  return new Promise(resolve => {
    const sock = net.connect({ port, host: '127.0.0.1', allowHalfOpen: o.lingerMs !== undefined })
    const head = [`${method} ${path} HTTP/1.1`, 'Host: 127.0.0.1', `Content-Length: ${body.length}`,
      ...(o.close ? ['Connection: close'] : []), ...Object.entries(o.headers ?? {}).map(([k, v]) => `${k}: ${v}`)]
    let text = '', sent = 0, reset = false, answered = false, gaveUp = false
    sock.write(head.join('\r\n') + '\r\n\r\n')
    const started = Date.now(), lateBefore = late
    const drip = setInterval(() => {
      if (sent >= body.length || sock.destroyed) return
      // What is due by now, so a late timer doesn't slow the client down; one that goes on after its 408 sends its
      // last byte only then.
      const most = o.lingerMs === undefined || answered ? body.length : body.length - 1
      const due = Math.min(most, Math.floor((Date.now() - started) / o.everyMs) * o.chunk)
      if (due > sent) sock.write(body.subarray(sent, due))
      sent = Math.max(sent, due)
    }, o.everyMs)
    const giveUp = setTimeout(() => { gaveUp = true; sock.destroy() }, 8000)
    sock.on('data', d => {
      text += d.toString()
      if (o.lingerMs === undefined || answered || !text.includes('\r\n\r\n')) return
      answered = true
      setTimeout(() => { clearInterval(drip); sock.end() }, o.lingerMs)
    })
    sock.on('error', (e: NodeJS.ErrnoException) => { if (e.code === 'ECONNRESET' || e.code === 'EPIPE') reset = true })
    sock.on('close', () => {
      clearInterval(drip)
      clearTimeout(giveUp)
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1] ?? 0)
      resolve({ status, ms: Date.now() - started, gaveUp, late: late - lateBefore, sent,
        body: text.slice(text.indexOf('\r\n\r\n') + 4), reset })
    })
  })
}
const json = { 'Content-Type': 'application/json' }
const near = (r: Sent, ms: number) => !r.gaveUp && r.ms >= ms - 100 && r.ms < ms + 700 + r.late
const csv = (n: number) => Buffer.from('email,note\n'
  + Array.from({ length: n }, (_, i) => `p${i}@x.com,${'n'.repeat(40)}`).join('\n') + '\n')
const file = csv(2000) // about 100 KB: an upload's deadline is 1 s + 2 s
const uploadMs = uploadDeadlineMs(file.length)

// Slow bodies: sign-in needs no account; the app's JSON routes read a body only when signed in.
async function slowBodies() {
  const password = Buffer.from(JSON.stringify({ password: 'p'.repeat(60) }))
  const [login, big, early, going, late, endless] = await Promise.all([
    send('POST', '/api/auth/login', password, { chunk: 1, everyMs: 100, headers: json }),
    send('POST', '/api/tables', Buffer.alloc(100 * 1024, 32), { chunk: 1024, everyMs: 100,
      headers: { ...json, Cookie: cookie } }),
    send('PUT', '/api/files/upload/not-a-link', file, { chunk: 1024, everyMs: 100 }),
    send('POST', '/api/auth/login', password, { chunk: 1, everyMs: 100, headers: json, lingerMs: 300 }),
    send('POST', '/api/late', Buffer.from(`{"name":"late"${' '.repeat(1000)}}`), { chunk: 100, everyMs: 100,
      headers: { ...json, Cookie: cookie }, lingerMs: 500 }),
    send('POST', '/api/auth/login', password, { chunk: 1, everyMs: 100, headers: json, lingerMs: 7000 }),
  ])
  check('a sign-in sent slowly: 408 and the server hangs up at the deadline', login.status === 408
    && near(login, 1000), login)
  check('signed in, a JSON body with a large declared size gets the same deadline (only an upload gets more)',
    big.status === 408 && near(big, 1000), { status: big.status, ms: big.ms })
  check('a route that answered before reading the body: the server hangs up at the deadline', early.status === 404
    && near(early, 1000), { status: early.status, ms: early.ms })
  // A client on Windows drops what it hadn't read yet when the connection is reset, the 408 with it.
  check('a client still sending when its 408 comes reads it, is not reset, and the connection closes when it stops',
    going.status === 408 && !going.reset && near(going, 1300), going)
  // What it sends after its 408 never reaches the route, even the rest of its body; one that never stops is hung up
  // 5 s after its 408.
  check('a body finished after its 408 never reaches its route', late.status === 408 && late.sent > 1000
    && reached.length === 0, { ...late, reached })
  check('a client that never stops sending after its 408 is hung up 5 s later', endless.status === 408
    && near(endless, 6000), endless)
}

// Uploads get longer, by their size.
async function uploads() {
  check('an upload of about 100 KB gets 3 s at 50 KB/s', uploadMs > 2900 && uploadMs < 3200, uploadMs)
  const boundary = `b${crypto.randomBytes(8).toString('hex')}`
  const form = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; `
    + 'filename="leads.csv"\r\nContent-Type: text/csv\r\n\r\n'), file, Buffer.from(`\r\n--${boundary}--\r\n`)])
  const formHeaders = { 'Content-Type': `multipart/form-data; boundary=${boundary}`, Cookie: cookie }
  const s1 = sheet(), s2 = sheet(), s3 = sheet(), s4 = sheet()
  const [link, slow, inApp, slowApp] = await Promise.all([
    send('PUT', `/api/files/upload/${uploadLink(s1)}`, file, { chunk: 10_240, everyMs: 150, close: true }),
    send('PUT', `/api/files/upload/${uploadLink(s2)}`, file, { chunk: 1024, everyMs: 100 }),
    send('POST', `/api/sheets/${s3}/import`, form, { chunk: 10_240, everyMs: 150, close: true,
      headers: formHeaders }),
    send('POST', `/api/sheets/${s4}/import`, form, { chunk: 1024, everyMs: 100, headers: formHeaders }),
  ])
  await new Promise(r => setTimeout(r, 200))
  check('through an upload link, sent over 1.5 s (past the 1 s deadline): imported', link.status === 201
    && rows(s1) === 2000, { status: link.status, ms: link.ms, rows: rows(s1), body: link.body.slice(0, 200) })
  check('sent slower than 50 KB/s: 408 and hung up at its own deadline, nothing imported',
    slow.status === 408 && near(slow, uploadMs) && rows(s2) === 0,
    { status: slow.status, ms: slow.ms, rows: rows(s2) })
  check('in the app, signed in, sent over 1.5 s: imported', inApp.status === 200 && rows(s3) === 2000,
    { status: inApp.status, ms: inApp.ms, rows: rows(s3), body: inApp.body.slice(0, 200) })
  check('in the app, sent slower: 408 and hung up at its own deadline, nothing imported',
    slowApp.status === 408 && near(slowApp, uploadDeadlineMs(form.length)) && rows(s4) === 0,
    { status: slowApp.status, ms: slowApp.ms, rows: rows(s4) })
  check('no upload, cut off or imported, leaves a file', leftovers() === 0, { leftovers: leftovers() })
}

// Once a request is all in, its answer isn't timed.
async function slowAnswers() {
  await Promise.all([['/api/slow-answer', 'its body read'], ['/api/files/slow-answer', 'its body unread']].map(
    async ([path, label]) => {
      const answer = await send('POST', path, Buffer.from('{"a":1}'), { chunk: 100, everyMs: 10, close: true,
        headers: { ...json, Cookie: cookie } })
      check(`an answer that takes 1.5 s, longer than the deadline, comes whole (${label})`, answer.status === 200
        && answer.body === '[1' + ',1'.repeat(14) + ']' && answer.ms >= 1400,
      { status: answer.status, ms: answer.ms })
    }))
}

// A request pipelined behind another's answer, its body never sent: at its deadline the server hangs up (the
// answer before it is cut short), and its 408 isn't written into that answer, whose socket it doesn't own yet.
async function pipelined() {
  const lateBefore = late
  const piped = await new Promise<{ text: string; ms: number }>(resolve => {
    const sock = net.connect(port, '127.0.0.1')
    let text = ''
    const started = Date.now()
    sock.write('POST /api/slow-answer HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n'
      + `Cookie: ${cookie}\r\nContent-Length: 7\r\n\r\n{"a":1}POST /api/auth/login HTTP/1.1\r\nHost: 127.0.0.1\r\n`
      + 'Content-Type: application/json\r\nContent-Length: 50\r\n\r\n')
    const giveUp = setTimeout(() => sock.destroy(), 8000)
    sock.on('data', d => { text += d.toString() })
    sock.on('error', () => {})
    sock.on('close', () => { clearTimeout(giveUp); resolve({ text, ms: Date.now() - started }) })
  })
  check('pipelined behind a slow answer, its body never sent: hung up at its deadline, no 408 inside the answer',
    piped.text.startsWith('HTTP/1.1 200') && !piped.text.includes('HTTP/1.1 408') && piped.ms >= 900
    && piped.ms < 1400 + late - lateBefore, { ms: piped.ms, text: piped.text.slice(-60) })
}

// The 5 s a client that never stops gets cover the rest. The answers come after the imports, which hold the event
// loop a little: a pipelined request's hang-up has 0.4 s to show before the answer it is behind would end.
await Promise.all([slowBodies(), uploads().then(() => Promise.all([slowAnswers(), pipelined()]))])

// The server is fine after the cut-offs.
{
  const after = await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: 'POST', headers: json,
    body: JSON.stringify({ password: 'p' }) })
  check('the server still answers at once after the cut-offs', after.status > 0 && after.status !== 408,
    after.status)
}

// Node's own deadline, from a request's first byte, is past the longest one here.
{
  const longest = uploadDeadlineMs(MAX_CSV_UPLOAD_BYTES)
  check('the server\'s requestTimeout: the headers\' deadline, the largest upload\'s, and a minute',
    server.requestTimeout === HTTP_HEADERS_TIMEOUT_MS + longest + 60_000, server.requestTimeout)
  const defaults = HTTP_HEADERS_TIMEOUT_MS + 120_000 + (500 * 1024 * 1024) / (128 * 1024) * 1000 + 60_000
  check('a test server\'s fallback covers the default settings\' backstop', defaults <= HTTP_REQUEST_TIMEOUT_MS,
    { defaults, fallback: HTTP_REQUEST_TIMEOUT_MS })
}

server.close()
server.closeAllConnections()
if (failures > 0) { console.log(`\n${failures} check(s) failed`); process.exit(1) }
console.log('\nall request deadline checks passed')
