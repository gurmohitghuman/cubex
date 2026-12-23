// Retrying a column's failed rows as the fix-failed-rows skill, get_run's guide and its answer tell an agent to:
// control_run rerun with mode "errored" sends the ❌ rows only. "missing" also takes the blank rows and the ones the
// column's rule kept out, so after a run on part of a sheet it would send the rest of it. A corrected setup is saved
// first (save_only) and its run_id rerun the same way. Through the MCP tools.
import assert from 'node:assert/strict'
import fs from 'node:fs'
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
const { toolGuide } = await import('../../server/src/services/tool-guide')
runMigrations()
console.warn = () => {}
// The one Sidequest the server's queue.ts holds: the rerun's job is made and never runs.
const { Sidequest } = createRequire(path.resolve('server/src/queue.ts'))('sidequest')
const job = { queue: () => job, timeout: () => job, maxAttempts: () => job, unique: () => job, availableAt: () => job,
  with: () => job, enqueue: async () => ({}) }
Sidequest.build = () => job

const CELLS = ['✅ Success', '❌ Failed', '', '⏭️ Condition not met', '❌ Failed', '✅ Success']
const config = { requestConfig: { method: 'GET', url: 'https://example.com/{{Name}}', headers: {} },
  responseMapping: [{ jsonPath: '$.x', columnName: 'X' }], batchSize: 2 }
const uid = uuid()
db.prepare('INSERT INTO users (id,password_hash) VALUES (?,?)').run(uid, 'x')

// A sheet whose HTTP API column "Call" ran on some rows, with a client to work on it.
async function sheet(name: string) {
  const tid = uuid(), sid = uuid(), run = uuid()
  db.prepare('INSERT INTO tables (id,user_id,name) VALUES (?,?,?)').run(tid, uid, name)
  db.prepare('INSERT INTO sheets (id,table_id,user_id,name,position,column_order) VALUES (?,?,?,?,0,?)')
    .run(sid, tid, uid, 'S', JSON.stringify(['Name', 'Call', 'X']))
  CELLS.forEach((cell, i) => db.prepare('INSERT INTO rows (id,sheet_id,user_id,row_index,data) VALUES (?,?,?,?,?)')
    .run(uuid(), sid, uid, i, JSON.stringify({ Name: `n${i}`, ...(cell ? { Call: cell } : {}) })))
  db.prepare(`INSERT INTO http_runs (id, sheet_id, user_id, config, status, master_column_name)
    VALUES (?,?,?,?, 'completed', 'Call')`).run(run, sid, uid, JSON.stringify(config))
  db.prepare(`INSERT INTO http_column_associations
    (id, sheet_id, user_id, master_column_name, extracted_column_name, run_id) VALUES (?,?,?, 'Call', 'X', ?)`)
    .run(uuid(), sid, uid, run)
  const mcp = buildMcpServer({ userId: uid, tokenId: 'tok', tokenName: 'n', scopes: new Set(['read', 'write', 'run']) })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await mcp.connect(serverSide)
  const client = new Client({ name: 'unit', version: '1.0.0' })
  await client.connect(clientSide)
  const call = async (tool: string, args: object) => {
    const res = await client.callTool({ name: tool, arguments: args as Record<string, unknown> }) as
      { isError?: boolean; content: Array<{ text: string }> }
    assert.notEqual(res.isError, true, res.content[0].text)
    return JSON.parse(res.content[0].text) as Record<string, any>
  }
  const newest = () => db.prepare('SELECT target_rows, config FROM http_runs WHERE sheet_id = ? ORDER BY rowid DESC')
    .get(sid) as { target_rows: string; config: string }
  return { sid, run, call, newest, close: async () => { await client.close(); await mcp.close() } }
}

// The rows a rerun with this mode takes.
async function rowsSent(mode: string): Promise<number[]> {
  const s = await sheet(mode)
  await s.call('control_run', { run_type: 'http', run_id: s.run, action: 'rerun', mode })
  await s.close()
  return JSON.parse(s.newest().target_rows)
}

assert.deepEqual(await rowsSent('errored'), [1, 4])
console.log('ok   errored sends the two failed rows')
assert.deepEqual(await rowsSent('missing'), [1, 2, 3, 4])
console.log('ok   missing also sends the blank row and the one the rule kept out')

const s = await sheet('corrected')
const saved = await s.call('run_http_enrichment', { sheet_id: s.sid, master_column_name: 'Call', save_only: true,
  url: 'https://example.com/v2/{{Name}}', response_mapping: [{ json_path: '$.x', column_name: 'X' }] })
await s.call('control_run', { run_type: 'http', run_id: saved.run_id, action: 'rerun', mode: 'errored' })
assert.deepEqual(JSON.parse(s.newest().target_rows), [1, 4])
assert.equal(JSON.parse(s.newest().config).requestConfig.url, 'https://example.com/v2/{{Name}}')
console.log('ok   a corrected setup, saved without running, is rerun on the failed rows only')

// A 200 whose JSONPath matched nothing (lib/http-cell-values.ts) is no error: the skill finds it by its cell.
db.prepare(`UPDATE rows SET data = json_set(data, '$.Call', '⏭️ Skipped', '$.X', '⏭️ No data')
  WHERE sheet_id = ? AND row_index = 5`).run(s.sid)
const found = await s.call('read_rows', { sheet_id: s.sid,
  where: [{ column: 'X', operator: 'contains', value: '⏭️ No data' }] })
assert.deepEqual(found.rows.map((r: { index: number }) => r.index), [5])
await s.close()
console.log('ok   rows whose JSONPath matched nothing are found by "⏭️ No data"')

// The words an agent reads before it retries.
const skill = fs.readFileSync(path.join('plugins', 'cubex', 'skills', 'fix-failed-rows', 'SKILL.md'), 'utf8')
assert.match(skill, /`action: "rerun"`, the `run_type`, the `run_id` and `mode: "errored"`/)
const guide = toolGuide('get_run')
assert.match(JSON.stringify(guide), /control_run rerun \(mode errored/)
console.log('ok   the skill and get_run\'s guide name errored')
passed()
