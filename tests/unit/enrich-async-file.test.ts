// A job's results file (services/enrich-async-file.ts) from a local file host reached by name through the e2e net
// shim, the SSRF guard untouched: every way a download can go wrong (a reset mid-file, a host that stalls, a file
// over the byte cap) ends as the row's plain-words error, never a throw or a hang; a file past the row cap (its host
// sending on and on) stops at it and the download is ended; quotes, a byte-order mark and a header-only file read
// right.
import assert from 'node:assert/strict'
import http from 'node:http'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }
process.env.ENRICH_ASYNC_FILE_MAX_BYTES = String(2 * 1024 * 1024)
process.env.ENRICH_ASYNC_FILE_TIMEOUT_MS = '1500'
process.env.ENRICH_ASYNC_PART_ROWS = '50000'
let uncaught: unknown = null
process.on('uncaughtException', e => { uncaught = e })

let mode = ''
let closed = false
const host = http.createServer((req, res) => {
  res.on('close', () => { closed = true })
  res.writeHead(200, { 'content-type': 'text/csv' })
  if (mode === 'reset') {
    res.write(`name,email\n${'a,b\n'.repeat(1000)}`)
    setTimeout(() => req.socket.destroy(), 50)
  } else if (mode === 'stall') {
    res.write('name,email\n')
  } else if (mode === 'big') {
    const line = 'Example Plumbing,office@example.com\n'.repeat(1000)
    let n = 0
    const pump = () => {
      while (n < 200 && res.write(line)) n++
      if (n < 200) res.once('drain', pump); else res.end()
    }
    res.write('name,email\n')
    pump()
  } else if (mode === 'rows') {
    // Rows past the cap keep coming until the reader hangs up (or past the byte cap): only a reader that really
    // stops at the cap reads this file as cut.
    const chunk = 'x,y\n'.repeat(1000)
    let sent = 0
    let gone = false
    res.on('close', () => { gone = true })
    const pump = () => {
      while (!gone && sent < 3 * 1024 * 1024 && res.write(chunk)) sent += chunk.length
      if (gone || sent >= 3 * 1024 * 1024) res.end(); else res.once('drain', pump)
    }
    res.write('n,e\n')
    pump()
  } else if (mode === 'quotes') {
    res.end('\uFEFFname,"note"\n"Acme, Inc","line1\nline2 ""q"""\n')
  } else {
    res.end('name,email\n')
  }
})
await new Promise<void>(resolve => host.listen(0, '127.0.0.1', resolve))
const port = (host.address() as { port: number }).port
process.env.E2E_RECEIVER_PORT = String(port)
await import('../e2e/net-shim.cjs')
const { readResultsFile } = await import('../../server/src/services/enrich-async-file')
const { ENRICH_ASYNC_MAX_ROWS } = await import('../../server/src/lib/constants')

let failures = 0
async function ok(name: string, fn: () => Promise<void>): Promise<void> {
  try { await fn(); console.log(`  ok - ${name}`) } catch (err) { failures++; console.error(`  FAIL - ${name}:`, err) }
}
async function read(m: string) {
  mode = m
  closed = false
  const parts: Array<Array<Record<string, string>>> = []
  const out = await readResultsFile(`http://files.cubex-e2e.invalid:${port}/f.csv`, p => { parts.push(p); return true })
  return { out, parts }
}

await ok('a reset mid-file is a plain-words error', async () => {
  const { out } = await read('reset')
  assert.ok('error' in out && /^The results file couldn't be read/.test(out.error), JSON.stringify(out))
})

await ok('a host that stalls is cut at the deadline', async () => {
  const at = Date.now()
  const { out } = await read('stall')
  assert.ok('error' in out && /didn't arrive within/.test(out.error), JSON.stringify(out))
  assert.ok(Date.now() - at < 5000, 'ended by the deadline')
})

await ok('a file over the byte cap is refused', async () => {
  const { out } = await read('big')
  assert.deepEqual(out, { error: 'The results file is over 2 MB.' })
})

await ok('a file past the row cap stops there and the download ends', async () => {
  const { out, parts } = await read('rows')
  assert.deepEqual(out, { rows: ENRICH_ASYNC_MAX_ROWS, cut: true })
  assert.equal(parts.flat().length, ENRICH_ASYNC_MAX_ROWS)
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.ok(closed, 'the connection is closed')
})

await ok('quotes, a byte-order mark and a header-only file read right', async () => {
  const { out, parts } = await read('quotes')
  assert.deepEqual(out, { rows: 1, cut: false })
  assert.deepEqual(parts[0][0], { name: 'Acme, Inc', note: 'line1\nline2 "q"' })
  const empty = await read('header')
  assert.deepEqual(empty.out, { rows: 0, cut: false })
})

await ok('a link the guard refuses is a plain-words error', async () => {
  const out = await readResultsFile('http://127.0.0.1:9/f.csv', () => true)
  assert.ok('error' in out && /link isn't allowed/.test(out.error))
})

await ok('nothing threw outside the reader', async () => {
  await new Promise(resolve => setTimeout(resolve, 200))
  assert.equal(uncaught, null)
})

host.close()
if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1) }
console.log('\nall enrich-async-file checks passed')
