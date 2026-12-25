// The row limit without counting the sheet (rowRoom, lib/sql-helpers.ts). It says the same as a count of every row
// would: whether the rows wanted fit and, when they don't, exactly how many do. Checked on 3,000 random sheets
// (gaps, positions below 0, sheets at and past the limit), on one with wide gaps, on one a sort is moving, and for a
// list job's destination with results still waiting for it. MAX_ROWS_PER_SHEET is 20 here, read before the server's
// modules load. (That nothing counts a sheet far from the limit: rows-not-counted.test.ts.)
import assert from 'node:assert/strict'
import { v4 as uuid } from 'uuid'

process.env.MAX_ROWS_PER_SHEET = '20'
const MAX = 20
const { undoKit } = await import('./run-undo-kit')
const { countRows, rowRoom } = await import('../../server/src/lib/sql-helpers')
const { withSheetBusy } = await import('../../server/src/lib/sheet-busy')
const { buildPlan, dropPlan, moveRowsDown, moveRowsUp, savePlan } = await import('../../server/src/lib/sort-plan')
const { appendRows } = await import('../../server/src/services/rows-write')
const { destRoom } = await import('../../server/src/services/enrich-list-room')

const { db, uid, ok, sheet, done } = undoKit('row-room')
const names = (n: number) => Array.from({ length: n }, (_, i) => ({ Name: `r${i}` }))
const addAt = db.prepare("INSERT INTO rows (id,sheet_id,user_id,row_index,data) VALUES (?,?,?,?,'{}')")

// Whether `wanted` more rows fit, and the room when they don't, as a count of every row has it.
function sameAsCount(sid: string, wanted: number, where: string): void {
  const left = MAX - countRows(sid, uid)
  const room = rowRoom(sid, uid, wanted)
  assert.equal(room >= wanted, left >= wanted, `${where}: ${wanted} wanted, ${left} left, rowRoom says ${room}`)
  if (room < wanted) assert.equal(room, left, `${where}: ${wanted} wanted and refused`)
  assert.ok(room <= left, `${where}: more room (${room}) than there is (${left})`)
}

await ok('3,000 random sheets, four sizes asked on each: the same answer as a count', () => {
  // mulberry32: the same sheets every time.
  let seed = 20261225
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
  const sid = sheet([], ['Name'])
  const empty = db.prepare('DELETE FROM rows WHERE sheet_id = ?')
  db.transaction(() => {
    for (let k = 0; k < 3000; k++) {
      empty.run(sid)
      const rows = Math.floor(random() * (MAX + 4)) // up to 3 past the limit (it was lowered since)
      const gap = [1, 1, 3, 50][Math.floor(random() * 4)]
      let at = Math.floor(random() * 3) * 7 - 7
      for (let i = 0; i < rows; i++) { addAt.run(uuid(), sid, uid, at); at += 1 + Math.floor(random() * gap) }
      for (const wanted of [1, 2, 5, MAX]) sameAsCount(sid, wanted, `sheet ${k} (${rows} rows, gaps up to ${gap - 1})`)
    }
  }).immediate()
})

await ok('a sheet with wide gaps takes rows up to the limit, then says how many fit', () => {
  const sid = sheet([], ['Name'])
  for (const at of [3, 90, 400, 401, 7000]) addAt.run(uuid(), sid, uid, at)
  assert.deepEqual(appendRows(sid, uid, names(16)), { fail: 'cap', remaining: 15 })
  assert.ok('ok' in appendRows(sid, uid, names(14)))
  assert.deepEqual(appendRows(sid, uid, names(2)), { fail: 'cap', remaining: 1 })
  assert.ok('ok' in appendRows(sid, uid, names(1)))
  assert.deepEqual(appendRows(sid, uid, names(1)), { fail: 'cap', remaining: 0 })
  assert.equal(countRows(sid, uid), MAX)
})

await ok('a sheet a sort is moving: half its rows up, all of them, then back down; a row added meanwhile', async () => {
  const sid = sheet(names(12), ['Name'])
  const check = (where: string) => { for (const wanted of [1, 7, 8, 9, MAX]) sameAsCount(sid, wanted, where) }
  const outcome = await withSheetBusy(sid, 'sorting', async reserve => {
    const at = db.prepare('SELECT rowid, row_index FROM rows WHERE sheet_id = ? ORDER BY row_index').raw()
      .all(sid) as Array<[number, number]>
    const base = 12
    reserve(base + 12)
    const { plan } = buildPlan(at.map(r => r[0]), at.map(r => r[1]), Uint32Array.from(at, (_, i) => 11 - i), base)
    await savePlan(sid, uid, plan)
    // As between two of the sort's slices: the first half of the plan's rows are up.
    const up = db.prepare('UPDATE rows SET row_index = ? WHERE rowid = ?')
    for (let i = 0; i < 6; i++) up.run(plan.base + plan.newAt[i], plan.rowIds[i])
    check('half the rows up')
    await moveRowsUp(plan)
    check('every row up')
    assert.deepEqual(appendRows(sid, uid, names(9)), { fail: 'cap', remaining: 8 })
    const added = appendRows(sid, uid, names(1))
    assert.ok('ok' in added && added.ok.rows[0].index === 24, 'the row lands above the range the sort uses')
    check('a row added above the sort')
    await moveRowsDown(plan)
    check('the rows back down, the added one far above')
    dropPlan(sid)
  })
  assert.equal(outcome, undefined)
  assert.ok('ok' in appendRows(sid, uid, names(7)))
  assert.deepEqual(appendRows(sid, uid, names(1)), { fail: 'cap', remaining: 0 })
})

const src = sheet([{ Company: 'Acme' }], ['Company', 'People'])
const waiting = (dest: string, items: number) => {
  const run = uuid()
  db.prepare(`INSERT INTO http_runs (id,sheet_id,user_id,config,status,master_column_name,dest_sheet_id)
    VALUES (?,?,?,'{}','running','People',?)`).run(run, src, uid, dest)
  db.prepare(`INSERT INTO enrichment_list_items (id,user_id,run_id,source_sheet_id,source_row_id,dest_sheet_id,
    items_json,item_count) VALUES (?,?,?,?,?,?,'{}',?)`).run(uuid(), uid, run, src, uuid(), dest, items)
}
await ok("a list job's destination: its rows and the results waiting for it both count against the limit", () => {
  const dest = sheet(names(10), ['Name'])
  waiting(dest, 6)
  assert.equal(destRoom(dest, uid)!.room, 4)
  assert.equal(destRoom(dest, uid, 5)!.room, 4, 'more wanted than fit: the exact room')
  waiting(dest, 4)
  assert.equal(destRoom(dest, uid)!.room, 0)
  assert.equal(destRoom(uuid(), uid), null)
  // Gaps bring the positions near the limit: the waiting results must be in what is asked for, or the room reads 0.
  const gaps = sheet([], ['Name'])
  for (const at of [0, 12]) addAt.run(uuid(), gaps, uid, at)
  waiting(gaps, 7)
  assert.equal(destRoom(gaps, uid)!.room, 11, '20 less 2 rows and 7 waiting')
})

done()
