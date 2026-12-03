// batchUpdateRows (REST and MCP change_rows updates, keyed writes, a local table's ready Searches) finds its rows by
// id: the plan must look each id up in the id index, never walk the sheet's (sheet_id, user_id, row_index) index,
// which a fresh install (no planner statistics) picked: 37 ms a batch at 200,000 rows. And it still only finds this
// sheet's rows of this account.
import assert from 'node:assert/strict'
import { v4 as uuid } from 'uuid'
import dbMod from '../../server/src/lib/db'
import migMod from '../../server/src/db/migrate'
import batchMod from '../../server/src/services/rows-batch-update'
const { db } = dbMod as typeof import('../../server/src/lib/db')
const { runMigrations } = migMod as typeof import('../../server/src/db/migrate')
const { batchUpdateRows } = batchMod as typeof import('../../server/src/services/rows-batch-update')

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }
runMigrations()
console.warn = () => {}

let failures = 0
function check(label: string, fn: () => void) {
  try { fn(); console.log('ok  ', label) }
  catch (e) { failures++; console.log('FAIL', label, '\n ', (e as Error).stack) }
}

const uid = uuid(), tid = uuid()
db.prepare('INSERT INTO users (id,password_hash) VALUES (?,?)').run(uid, 'x')
db.prepare('INSERT INTO tables (id,user_id,name) VALUES (?,?,?)').run(tid, uid, 'T')
function sheet(rows: number): { sid: string; ids: string[] } {
  const sid = uuid()
  db.prepare('INSERT INTO sheets (id,table_id,user_id,name,position,column_order) VALUES (?,?,?,?,0,?)')
    .run(sid, tid, uid, `S_${sid.slice(0, 8)}`, JSON.stringify(['Area']))
  const ins = db.prepare('INSERT INTO rows (id,sheet_id,user_id,row_index,data) VALUES (?,?,?,?,?)')
  const ids: string[] = []
  db.transaction(() => {
    for (let i = 0; i < rows; i++) { const id = uuid(); ids.push(id); ins.run(id, sid, uid, i, '{"Area":"x"}') }
  }).immediate()
  return { sid, ids }
}
const a = sheet(3000)
const b = sheet(1)

// Every statement batchUpdateRows prepares, as it prepares them.
const seen: string[] = []
const prepare = db.prepare.bind(db)
;(db as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
  seen.push(sql)
  return prepare(sql)
}

check('an update finds its rows and writes them', () => {
  const out = batchUpdateRows(a.sid, uid, [
    { rowId: a.ids[5], cells: { Area: 'Leeds' } }, { rowId: a.ids[2999], cells: { Area: 'York' } },
  ], 'rest')
  assert.deepEqual(out, { ok: { updated: 2 } })
  const data = db.prepare('SELECT data FROM rows WHERE id IN (?, ?) ORDER BY row_index').pluck()
    .all(a.ids[5], a.ids[2999])
  assert.deepEqual(data.map(d => JSON.parse(d as string).Area), ['Leeds', 'York'])
})

// A batch of 1,000 (a ready pass's page): the planner without statistics took the sheet index for a list this long.
check('the lookup by id uses the id index, not the sheet index, for a batch of 1,000', () => {
  const ids = a.ids.slice(1000, 2000)
  seen.length = 0
  assert.deepEqual(batchUpdateRows(a.sid, uid, ids.map(rowId => ({ rowId, cells: { Area: 'y' } })), 'rest'),
    { ok: { updated: 1000 } })
  const sql = seen.find(s => /\bid IN \(/.test(s) && /FROM rows/.test(s))
  assert.ok(sql, 'the lookup statement was prepared')
  const plan = prepare(`EXPLAIN QUERY PLAN ${sql}`).all(a.sid, uid, ...ids) as Array<{ detail: string }>
  const details = plan.map(p => p.detail)
  assert.ok(details.some(d => /^SEARCH rows USING INDEX \S+ \(id=\?\)$/.test(d)), details.join(' | '))
  assert.ok(!details.some(d => /sheet_id=\?/.test(d)), details.join(' | '))
})

check("another sheet's row is not found, and nothing is written", () => {
  const out = batchUpdateRows(a.sid, uid, [
    { rowId: a.ids[6], cells: { Area: 'Hull' } }, { rowId: b.ids[0], cells: { Area: 'Hull' } },
  ], 'rest')
  assert.deepEqual(out, { fail: 'not_found' })
  const data = db.prepare('SELECT data FROM rows WHERE id IN (?, ?)').pluck().all(a.ids[6], b.ids[0])
  assert.deepEqual(data.map(d => JSON.parse(d as string).Area), ['x', 'x'])
})

check("another account's sheet finds nothing", () => {
  const out = batchUpdateRows(a.sid, uuid(), [{ rowId: a.ids[7], cells: { Area: 'Hull' } }], 'rest')
  assert.deepEqual(out, { fail: 'not_found' })
})

if (failures) { console.error(`${failures} failed`); process.exit(1) }
console.log('rows-batch-update-plan: all passed')
