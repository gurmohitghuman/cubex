// Retrying an HTTP API column's failed rows (what the fix-failed-rows skill and control_run's guide tell an agent to
// do): control_run rerun with mode "errored" sends the ❌ rows only. "missing" also takes the blank rows and the ones
// the column's rule kept out, so after a run on part of a sheet it would send the rest of it. Through the MCP tool.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { v4 as uuid } from 'uuid'
import { passed } from './ends-on-its-own'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }
const { db } = await import('../../server/src/lib/db')
const { runMigrations } = await import('../../server/src/db/migrate')
const { buildMcpServer } = await import('../../server/src/mcp/build-server')
const { Client } = await import('@modelcontextprotocol/client')
const { InMemoryTransport } = await import('@modelcontextprotocol/server')
runMigrations()
console.warn = () => {}
// The one Sidequest the server's queue.ts holds: the rerun's job is made and never runs.
const { Sidequest } = createRequire(path.resolve('server/src/queue.ts'))('sidequest')
const job = { queue: () => job, timeout: () => job, maxAttempts: () => job, unique: () => job, availableAt: () => job,
  with: () => job, enqueue: async () => ({}) }
Sidequest.build = () => job

const CELLS = ['✅ Success', '❌ Error: HTTP 500', '', '⏭️ Condition not met',
  '❌ Error: timed out', '✅ Success']
const config = { requestConfig: { method: 'GET', url: 'https://example.com/{{Name}}', headers: {} },
  responseMapping: [{ jsonPath: '$.x', columnName: 'X' }], batchSize: 2 }
const uid = uuid()
db.prepare('INSERT INTO users (id,password_hash) VALUES (?,?)').run(uid, 'x')

// A sheet whose column ran on some rows, and the rows a rerun with this mode takes.
async function rowsSent(mode: string): Promise<number[]> {
  const tid = uuid(), sid = uuid(), run = uuid()
  db.prepare('INSERT INTO tables (id,user_id,name) VALUES (?,?,?)').run(tid, uid, `T ${mode}`)
  db.prepare('INSERT INTO sheets (id,table_id,user_id,name,position,column_order) VALUES (?,?,?,?,0,?)')
    .run(sid, tid, uid, 'S', JSON.stringify(['Name', 'Call', 'X']))
  CELLS.forEach((cell, i) => db.prepare('INSERT INTO rows (id,sheet_id,user_id,row_index,data) VALUES (?,?,?,?,?)')
    .run(uuid(), sid, uid, i, JSON.stringify({ Name: `n${i}`, ...(cell ? { Call: cell } : {}) })))
  db.prepare(`INSERT INTO http_runs (id, sheet_id, user_id, config, status, master_column_name)
    VALUES (?,?,?,?, 'completed', 'Call')`).run(run, sid, uid, JSON.stringify(config))
  const mcp = buildMcpServer({ userId: uid, tokenId: 'tok', tokenName: 'n', scopes: new Set(['read', 'write', 'run']) })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await mcp.connect(serverSide)
  const client = new Client({ name: 'unit', version: '1.0.0' })
  await client.connect(clientSide)
  const res = await client.callTool({ name: 'control_run', arguments: { run_type: 'http', run_id: run, action: 'rerun',
    mode } }) as { isError?: boolean; content: Array<{ text: string }> }
  assert.notEqual(res.isError, true, res.content[0].text)
  const made = db.prepare('SELECT target_rows FROM http_runs WHERE sheet_id = ? ORDER BY rowid DESC LIMIT 1')
    .pluck().get(sid) as string
  await client.close(); await mcp.close()
  return JSON.parse(made)
}

assert.deepEqual(await rowsSent('errored'), [1, 4])
console.log('ok   errored sends the two failed rows')
assert.deepEqual(await rowsSent('missing'), [1, 2, 3, 4])
console.log('ok   missing also sends the blank row and the one the rule kept out')
passed()
