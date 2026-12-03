// Auto-run of a local business table's "Businesses found" readies rows inside its pick (services/autorun-pick.ts
// PickReadier, services/local-searches.ts autorunReadier), against the repo's mock treg, the job queue only recording:
//   - a write refused for a reason that lasts (Area made a webhook's raw column): the tick takes nothing, the
//     queued row stays queued, the watermark stays, nothing is written, and auto-run pauses with why (a later tick
//     doesn't try again); turned on again once fixed, both rows are readied and taken;
//   - a write refused while another job holds the sheet (it took the sheet while the pick awaited): nothing written,
//     and auto-run isn't paused for it;
//   - the pick's write: one write a row; a clean column reading Area is told by span, no queue entry a row;
//   - only the rows the pick takes are readied: with more added than a tick takes, the rest keep an empty Search
//     until a later tick takes them.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { tregKit } from './token-replay-treg-kit'
const kit = await tregKit('local-businesses-autorun')
const { db, uid, ok, done, idle } = kit
const { localInputOf } = await import('../../server/src/lib/local/input')
const { createLocalTable } = await import('../../server/src/services/local-create')
const { appendRows } = await import('../../server/src/services/rows-write')
const { batchUpdateRows } = await import('../../server/src/services/rows-batch-update')
const { saveAutorunSettings } = await import('../../server/src/services/autorun-settings')
const { autorunTick } = await import('../../server/src/services/autorun-loop')
const { autorunReadier } = await import('../../server/src/services/local-searches')
const { loadEntry } = await import('../../server/src/services/autorun-entry')
const { withSheetBusy } = await import('../../server/src/lib/sheet-busy')
const { startCleanColumn } = await import('../../server/src/services/clean-column')

const FOUND = 'Businesses found'
async function make(b: Record<string, unknown>) {
  const i = localInputOf({ steps: [], ...b }, 'v1')
  if ('error' in i) throw new Error(i.error)
  const m = await createLocalTable(uid, i.ok)
  if (!('ok' in m)) throw new Error(JSON.stringify(m))
  return m.ok
}
const rowsOf = (sheet: string) => db.prepare('SELECT id, data FROM rows WHERE sheet_id = ? ORDER BY row_index')
  .all(sheet).map(r => ({ id: (r as { id: string }).id, ...JSON.parse((r as { data: string }).data) }) as
    Record<string, string>)
async function autorunOn(sheet: string): Promise<string> {
  const on = await saveAutorunSettings(uid, sheet, { column: FOUND, enabled: true, where: null, dailyCapUsd: 5,
    dailyRowCap: null }, { hasSecretsScope: false })
  assert.ok('ok' in on, JSON.stringify(on))
  return db.prepare('SELECT id FROM autorun_columns WHERE sheet_id = ? AND status_column = ?').pluck()
    .get(sheet, FOUND) as string
}
const entryOf = (id: string) => db.prepare(`SELECT watermark_row_index AS w, paused_reason AS reason,
  paused_message AS why FROM autorun_columns WHERE id = ?`).get(id) as { w: number; reason: string | null; why: string }
const queued = (id: string) => db.prepare('SELECT row_id FROM autorun_pending WHERE autorun_id = ?').pluck().all(id)
const autoRuns = (sheet: string) => db.prepare(`SELECT id, target_rows FROM http_runs WHERE sheet_id = ?
  AND autorun_id IS NOT NULL ORDER BY created_at, rowid`).all(sheet) as Array<{ id: string; target_rows: string }>

await ok('a ready write refused, lasting: nothing taken, nothing written, auto-run paused with why', async () => {
  const t = await make({ business: 'plumbers', areas: ['Sydney'], country: 'AU' })
  const entry = await autorunOn(t.searchesSheetId)
  const first = rowsOf(t.searchesSheetId)[0]
  // The first row, at the watermark, edited to an area alone: queued. A row added past the watermark: new.
  const edit = { rowId: first.id, cells: { Search: '', Area: 'Coogee' } }
  assert.ok('ok' in batchUpdateRows(t.searchesSheetId, uid, [edit], 'rest'))
  assert.ok('ok' in appendRows(t.searchesSheetId, uid, [{ Area: 'Bondi' }]))
  await idle(t.searchesSheetId)
  const before = entryOf(entry).w
  assert.deepEqual(queued(entry), [first.id])
  db.prepare(`INSERT INTO webhook_sources (id, user_id, sheet_id, token_hash, raw_column_name)
    VALUES (?, ?, ?, ?, 'Area')`).run(randomUUID(), uid, t.searchesSheetId, randomUUID())
  const unchanged = [['', 'Coogee'], [undefined, 'Bondi']]
  for (let tick = 0; tick < 2; tick++) {
    await autorunTick(entry)
    assert.deepEqual(autoRuns(t.searchesSheetId), [])
    assert.deepEqual(queued(entry), [first.id])
    assert.equal(entryOf(entry).w, before)
    assert.deepEqual(rowsOf(t.searchesSheetId).map(r => [r.Search, r.Area]), unchanged)
    assert.deepEqual({ ...entryOf(entry), w: 0 }, { w: 0, reason: 'setup', why: "Rows in Searches couldn't be made "
      + 'ready: Webhook provenance column(s) cannot be written directly: Area. '
      + 'Fix that, then turn auto-run on again.' })
  }

  db.prepare('DELETE FROM webhook_sources WHERE sheet_id = ?').run(t.searchesSheetId)
  assert.equal(await autorunOn(t.searchesSheetId), entry)
  assert.equal(entryOf(entry).reason, null)
  await autorunTick(entry)
  const runs = autoRuns(t.searchesSheetId)
  assert.equal(runs.length, 1)
  assert.deepEqual(JSON.parse(runs[0].target_rows), [0, 1])
  assert.deepEqual(rowsOf(t.searchesSheetId).map(r => [r.Search, r.Area, r[FOUND]?.slice(0, 1)]),
    [['plumbers', 'Coogee, Australia', '⏳'], ['plumbers', 'Bondi, Australia', '⏳']])
  await idle(t.searchesSheetId)
})

await ok('only the rows a tick takes are readied; the rest wait for a later tick', async () => {
  const t = await make({ business: 'cafes', areas: ['Perth'], country: 'AU' })
  const entry = await autorunOn(t.searchesSheetId)
  const added = Array.from({ length: 1200 }, (_, k) => ({ Area: `Town ${k}` }))
  assert.ok('ok' in appendRows(t.searchesSheetId, uid, added))
  await idle(t.searchesSheetId)
  const readied = () => rowsOf(t.searchesSheetId).slice(1).filter(r => r.Search === 'cafes')
  await autorunTick(entry)
  const [one] = autoRuns(t.searchesSheetId)
  const took = JSON.parse(one.target_rows) as number[]
  assert.ok(took.length > 0 && took.length < added.length, String(took.length))
  assert.equal(readied().length, took.length)
  assert.ok(readied().every(r => r.Area.endsWith(', Australia')))
  const waiting = rowsOf(t.searchesSheetId).slice(1 + took.length)
  assert.ok(waiting.every(r => r.Search === undefined && !r.Area.includes(',')))
  // That run done, the next tick takes (and readies) the rows after it.
  await idle(t.searchesSheetId)
  db.prepare("UPDATE http_runs SET status = 'completed' WHERE id = ?").run(one.id)
  await autorunTick(entry)
  const two = autoRuns(t.searchesSheetId)[1]
  const next = JSON.parse(two.target_rows) as number[]
  assert.equal(next[0], took[took.length - 1] + 1)
  assert.equal(readied().length, took.length + next.length)
  await idle(t.searchesSheetId)
})

await ok('a ready write refused while another job holds the sheet: nothing written, not a pause', async () => {
  const t = await make({ business: 'bakers', areas: ['Hobart'], country: 'AU' })
  const entry = await autorunOn(t.searchesSheetId)
  assert.ok('ok' in appendRows(t.searchesSheetId, uid, [{ Area: 'Sandy Bay' }]))
  await idle(t.searchesSheetId)
  const config = JSON.parse(db.prepare(`SELECT config FROM http_runs WHERE sheet_id = ? AND master_column_name = ?
    ORDER BY created_at DESC, rowid DESC LIMIT 1`).pluck().get(t.searchesSheetId, FOUND) as string)
  const ready = autorunReadier(loadEntry(entry)!, config)!
  const added = db.prepare('SELECT rowid FROM rows WHERE sheet_id = ? AND row_index = 1').pluck()
    .get(t.searchesSheetId) as number
  const cells = ready.cells({ Area: 'Sandy Bay' })!
  assert.deepEqual(cells, { Search: 'bakers', Area: 'Sandy Bay, Australia' })
  const fills = new Map([[added, cells]])
  const held = await withSheetBusy(t.searchesSheetId, 'sorting', async () => ready.write(fills))
  assert.equal(held, false)
  assert.equal(ready.lasting(), null)
  assert.deepEqual([rowsOf(t.searchesSheetId)[1].Search, rowsOf(t.searchesSheetId)[1].Area], [undefined, 'Sandy Bay'])
  assert.equal(ready.write(fills), true, 'once the sheet is free')
  assert.deepEqual([rowsOf(t.searchesSheetId)[1].Search, rowsOf(t.searchesSheetId)[1].Area],
    ['bakers', 'Sandy Bay, Australia'])
  assert.equal(entryOf(entry).reason, null)
})

await ok('the pick\'s write: one write a row, a clean column on Area told by span, none queued', async () => {
  const t = await make({ business: 'barbers', areas: ['Darwin'], country: 'AU' })
  const clean = await startCleanColumn(uid, t.searchesSheetId, { source: 'Area', cleaner: 'lowercase',
    column: 'Area lower', autoRun: true })
  assert.ok(!('fail' in clean), JSON.stringify(clean))
  await idle(t.searchesSheetId)
  const reader = db.prepare("SELECT id FROM autorun_columns WHERE sheet_id = ? AND status_column = 'Area lower'")
    .pluck().get(t.searchesSheetId) as string
  const entry = await autorunOn(t.searchesSheetId)
  assert.ok('ok' in appendRows(t.searchesSheetId, uid, [{ Area: 'Nightcliff' }, { Area: 'Parap' }]))
  await idle(t.searchesSheetId)
  db.prepare('DELETE FROM autorun_pending WHERE autorun_id = ?').run(reader)
  const config = JSON.parse(db.prepare(`SELECT config FROM http_runs WHERE sheet_id = ? AND master_column_name = ?
    ORDER BY created_at DESC, rowid DESC LIMIT 1`).pluck().get(t.searchesSheetId, FOUND) as string)
  const ready = autorunReadier(loadEntry(entry)!, config)!
  const rowids = db.prepare('SELECT rowid FROM rows WHERE sheet_id = ? AND row_index > 0 ORDER BY row_index').pluck()
    .all(t.searchesSheetId) as number[]
  const fills = new Map(rowids.map((id, k) => [id, ready.cells({ Area: ['Nightcliff', 'Parap'][k] })!]))
  db.exec('CREATE TEMP TABLE row_writes (id INTEGER)')
  db.exec(`CREATE TEMP TRIGGER row_written AFTER UPDATE ON main.rows
    BEGIN INSERT INTO row_writes VALUES (NEW.rowid); END`)
  try {
    assert.equal(ready.write(fills), true)
  } finally {
    db.exec('DROP TRIGGER temp.row_written')
  }
  assert.deepEqual(db.prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT id) AS rows FROM row_writes').get(),
    { n: 2, rows: 2 })
  db.exec('DROP TABLE temp.row_writes')
  assert.deepEqual(rowsOf(t.searchesSheetId).slice(1).map(r => [r.Search, r.Area]),
    [['barbers', 'Nightcliff, Australia'], ['barbers', 'Parap, Australia']])
  assert.equal(db.prepare('SELECT COUNT(*) FROM autorun_pending WHERE autorun_id = ?').pluck().get(reader), 0)
  const spans = db.prepare(`SELECT s.run_id AS run, s.rowids FROM derived_spans s JOIN derived_span_marks m
    ON m.span_id = s.id WHERE m.autorun_id = ?`).all(reader) as Array<{ run: string | null; rowids: string }>
  assert.deepEqual(spans.map(x => [x.run, JSON.parse(x.rowids)]), [[null, rowids]])
})

await done()
