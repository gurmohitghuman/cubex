// A local business table's search start readies only the rows its run takes, as seeding takes them
// (services/enrich-seed-run.ts SeedReadier, services/local-searches.ts seedReadierFor), against the repo's mock
// treg, the job queue only recording (no search runs):
//   - "Run on 2 rows" with auto-run on: only those 2 rows are written; none is queued for auto-run, and its next
//     tick starts nothing;
//   - selected rows: only those;
//   - "Only run if" judges a row on its ready cells (an area alone has the country added); a row it keeps out is
//     marked and not written;
//   - "rows in the current filter": the saved filter picks the rows the sheet shows, by what they hold (as the
//     estimate counts them); those are judged on their ready cells, the others aren't written;
//   - cancelled while seeding: no row is written after the cancel, and none keeps ⏳;
//   - each row taken is written once (its ready cells with its ⏳: lib/ready-cells.ts), and a clean column reading
//     Area is told by span (no queue entry a row), then follows the ready cells.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { tregKit } from './token-replay-treg-kit'
const kit = await tregKit('local-businesses-seed')
const { db, uid, ok, done, idle } = kit
const { localInputOf } = await import('../../server/src/lib/local/input')
const { createLocalTable } = await import('../../server/src/services/local-create')
const { appendRows } = await import('../../server/src/services/rows-write')
const { startEnrichmentRun } = await import('../../server/src/services/enrich-run-start')
const { recallChoices, rerunInput } = await import('../../server/src/lib/enrich-run-recall')
const { newestColumnRun } = await import('../../server/src/services/enrich-column')
const { cancelRun } = await import('../../server/src/services/run-lifecycle')
const { saveAutorunSettings } = await import('../../server/src/services/autorun-settings')
const { autorunTick } = await import('../../server/src/services/autorun-loop')
const { startCleanColumn } = await import('../../server/src/services/clean-column')
const { derivedFollowTick } = await import('../../server/src/services/derived-follow')
const { loadEntry } = await import('../../server/src/services/autorun-entry')

const FOUND = 'Businesses found'
type Rows = { mode?: 'all' | 'filter' | 'selected'; test?: number; rowIndexes?: number[] }
async function table(business: string, areas: string[]) {
  const i = localInputOf({ business, areas: ['Sydney'], country: 'AU', steps: [] }, 'v1')
  if ('error' in i) throw new Error(i.error)
  const m = await createLocalTable(uid, i.ok)
  if (!('ok' in m)) throw new Error(JSON.stringify(m))
  if (areas.length) assert.ok('ok' in appendRows(m.ok.searchesSheetId, uid, areas.map(Area => ({ Area }))))
  await idle(m.ok.searchesSheetId)
  return m.ok.searchesSheetId
}
function start(sid: string, r: Rows, runIf?: string) {
  const recalled = recallChoices(newestColumnRun(sid, uid, FOUND)!.config, FOUND)
  const input = rerunInput(recalled, { mode: r.mode ?? 'all', status: 'any', test: r.test ?? null,
    rowIndexes: r.rowIndexes ?? null }, 1000)
  return startEnrichmentRun(uid, sid, runIf === undefined ? input : { ...input, runIf })
}
const rowsOf = (sid: string) => db.prepare('SELECT data FROM rows WHERE sheet_id = ? ORDER BY row_index').pluck()
  .all(sid).map(d => JSON.parse(d as string) as Record<string, string>)
// Each row as [Search, Area, its status's first character].
const shown = (sid: string) => rowsOf(sid).map(r => [r.Search, r.Area, r[FOUND]?.slice(0, 1) ?? ''])
const readied = (sid: string, business: string) => db.prepare(`SELECT COUNT(*) FROM rows WHERE sheet_id = ?
  AND json_extract(data, '$.Search') = ?`).pluck().get(sid, business) as number
const finish = (sid: string) => {
  db.prepare("UPDATE http_runs SET status = 'completed' WHERE sheet_id = ? AND setup_only = 0").run(sid)
  db.prepare(`UPDATE rows SET data = json_set(data, '$."${FOUND}"', '1') WHERE sheet_id = ?
    AND json_extract(data, '$."${FOUND}"') LIKE '⏳%'`).run(sid)
}

await ok('"Run on 2 rows" with auto-run on: 2 rows written, none queued, its next tick starts nothing', async () => {
  const sid = await table('dentists', Array.from({ length: 20 }, (_, k) => `Suburb ${k}`))
  const on = await saveAutorunSettings(uid, sid, { column: FOUND, enabled: true, where: null, dailyCapUsd: 5,
    dailyRowCap: null }, { hasSecretsScope: false })
  assert.ok('ok' in on, JSON.stringify(on))
  const entry = db.prepare('SELECT id FROM autorun_columns WHERE sheet_id = ?').pluck().get(sid) as string
  const s = await start(sid, { test: 2 })
  assert.ok('ok' in s, JSON.stringify(s))
  await idle(sid)
  // The first row (made by the create, ready already) and the first row added.
  assert.deepEqual(shown(sid).slice(0, 3), [['dentists', 'Sydney, Australia', '⏳'],
    ['dentists', 'Suburb 0, Australia', '⏳'], [undefined, 'Suburb 1', '']])
  assert.equal(readied(sid, 'dentists'), 2)
  assert.equal(db.prepare('SELECT COUNT(*) FROM autorun_pending WHERE autorun_id = ?').pluck().get(entry), 0)
  finish(sid)
  await autorunTick(entry)
  assert.equal(db.prepare('SELECT COUNT(*) FROM http_runs WHERE autorun_id = ?').pluck().get(entry), 0)
  assert.equal(readied(sid, 'dentists'), 2)
})

await ok('selected rows: only those are written', async () => {
  const sid = await table('vets', ['Bondi', 'Manly', 'Coogee', 'Bronte'])
  const s = await start(sid, { mode: 'selected', rowIndexes: [2, 4] })
  assert.ok('ok' in s, JSON.stringify(s))
  await idle(sid)
  assert.deepEqual(shown(sid), [['vets', 'Sydney, Australia', ''], [undefined, 'Bondi', ''],
    ['vets', 'Manly, Australia', '⏳'], [undefined, 'Coogee', ''], ['vets', 'Bronte, Australia', '⏳']])
  finish(sid)
})

await ok('"Only run if" judges a row on its ready cells; a row it keeps out is marked, not written', async () => {
  const sid = await table('cafes', ['Bondi', 'Hull, UK'])
  const s = await start(sid, {}, '{{Area}} contains "Australia"')
  assert.ok('ok' in s, JSON.stringify(s))
  await idle(sid)
  assert.deepEqual(shown(sid), [['cafes', 'Sydney, Australia', '⏳'], ['cafes', 'Bondi, Australia', '⏳'],
    [undefined, 'Hull, UK', '⏭']])
  finish(sid)
})

await ok('rows in the current filter: the rows the sheet shows, judged on their ready cells', async () => {
  const sid = await table('florists', ['Bondi', 'Manly', 'Bronte'])
  db.prepare('UPDATE sheets SET column_filters = ? WHERE id = ?')
    .run(JSON.stringify({ Area: { type: 'contains', value: 'b' } }), sid)
  const s = await start(sid, { mode: 'filter' })
  assert.ok('ok' in s, JSON.stringify(s))
  await idle(sid)
  // Bondi and Bronte are shown, and an empty Search no longer keeps them out; Sydney and Manly aren't shown.
  assert.deepEqual(shown(sid), [['florists', 'Sydney, Australia', ''], ['florists', 'Bondi, Australia', '⏳'],
    [undefined, 'Manly', ''], ['florists', 'Bronte, Australia', '⏳']])
  db.prepare('UPDATE sheets SET column_filters = NULL WHERE id = ?').run(sid)
  finish(sid)
})

await ok('cancelled while seeding: no row written after the cancel, none keeps ⏳', async () => {
  const sid = await table('roofers', [])
  const N = 40_000
  const ins = db.prepare('INSERT INTO rows (id, sheet_id, user_id, row_index, data) VALUES (?, ?, ?, ?, ?)')
  db.transaction(() => {
    for (let k = 1; k <= N; k++) ins.run(randomUUID(), sid, uid, k, JSON.stringify({ Area: `Town ${k}` }))
  }).immediate()
  const s = await start(sid, {})
  assert.ok('ok' in s, JSON.stringify(s))
  while (readied(sid, 'roofers') < 2) await new Promise(r => setTimeout(r, 1))
  // No await between the count and the cancel's flip: no slice can land in between.
  const atCancel = readied(sid, 'roofers')
  const c = await cancelRun('http', s.ok.runId, uid)
  assert.ok(!('fail' in c), JSON.stringify(c))
  await idle(sid)
  await new Promise(r => setTimeout(r, 50))
  assert.ok(atCancel < N, `${atCancel} of ${N} readied when it was cancelled`)
  assert.equal(readied(sid, 'roofers'), atCancel, 'nothing written after the cancel')
  assert.equal(db.prepare(`SELECT COUNT(*) FROM rows WHERE sheet_id = ? AND json_extract(data, '$."${FOUND}"')
    LIKE '⏳%'`).pluck().get(sid), 0)
  // Undo isn't asked here: the ready cells stay (they're an input fix-up; local-searches.ts says why).
})

await ok('each row taken written once; a clean column on Area told by span, none queued, then follows', async () => {
  const sid = await table('bakers', ['Bondi', 'Manly'])
  const clean = await startCleanColumn(uid, sid, { source: 'Area', cleaner: 'lowercase', column: 'Area lower',
    autoRun: true })
  assert.ok(!('fail' in clean), JSON.stringify(clean))
  await idle(sid)
  const entry = db.prepare("SELECT id FROM autorun_columns WHERE sheet_id = ? AND status_column = 'Area lower'")
    .pluck().get(sid) as string
  assert.deepEqual(rowsOf(sid).map(r => r['Area lower']), ['sydney, australia', 'bondi', 'manly'])
  db.prepare('DELETE FROM autorun_pending WHERE autorun_id = ?').run(entry)
  db.exec('CREATE TEMP TABLE row_writes (id INTEGER)')
  db.exec(`CREATE TEMP TRIGGER row_written AFTER UPDATE ON main.rows
    BEGIN INSERT INTO row_writes VALUES (NEW.rowid); END`)
  try {
    const s = await start(sid, {})
    assert.ok('ok' in s, JSON.stringify(s))
    await idle(sid)
  } finally {
    db.exec('DROP TRIGGER temp.row_written')
  }
  const writes = db.prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT id) AS rows FROM row_writes').get()
  db.exec('DROP TABLE temp.row_writes')
  assert.deepEqual(writes, { n: 3, rows: 3 }, 'three rows taken, each written once')
  assert.deepEqual(shown(sid), [['bakers', 'Sydney, Australia', '⏳'], ['bakers', 'Bondi, Australia', '⏳'],
    ['bakers', 'Manly, Australia', '⏳']])
  assert.equal(db.prepare('SELECT COUNT(*) FROM autorun_pending WHERE autorun_id = ?').pluck().get(entry), 0)
  const spans = db.prepare(`SELECT s.run_id AS run, s.rowids FROM derived_spans s JOIN derived_span_marks m
    ON m.span_id = s.id WHERE m.autorun_id = ?`).all(entry) as Array<{ run: string | null; rowids: string }>
  assert.equal(spans.length, 1)
  assert.equal(spans[0].run, null, 'the span names no run: a cancel leaves it')
  assert.equal(JSON.parse(spans[0].rowids).length, 2, 'the two rows given cells')
  await derivedFollowTick(loadEntry(entry)!)
  await idle(sid)
  assert.deepEqual(rowsOf(sid).map(r => r['Area lower']), ['sydney, australia', 'bondi, australia',
    'manly, australia'])
  finish(sid)
})

await done()
