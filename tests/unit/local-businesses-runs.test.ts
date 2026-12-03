// A local business table's search however it starts (services/local-searches.ts, local-find.ts, enrich-run-start.ts,
// autorun-loop.ts) against the repo's mock treg, the job queue only recording (no search runs):
//   - Search and Area renamed on Searches: Find businesses fills a row added by hand in the renamed columns and
//     searches it (the names come from the search's bindings, which the rename rewrote);
//   - First seen renamed on Businesses: the run keeps one day copy, into the renamed column, and the old name isn't
//     added back;
//   - a rerun from the column's menu fills a row added by hand first, and its run writes each business's own day;
//   - a row that can't be made ready fails the run in the start's background, not the start;
//   - auto-run of "Businesses found" fills a row added by hand as its pick takes it (more: local-businesses-autorun);
//   - the banner's view names the table's sheets in the trash.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { tregKit } from './token-replay-treg-kit'
const kit = await tregKit('local-businesses-runs')
const { db, uid, ok, done, idle } = kit
const { localInputOf } = await import('../../server/src/lib/local/input')
const { createLocalTable } = await import('../../server/src/services/local-create')
const { estimateFindBusinesses, startFindBusinesses } = await import('../../server/src/services/local-find')
const { loadLocal, localBannerView } = await import('../../server/src/services/local-store')
const { appendRows } = await import('../../server/src/services/rows-write')
const { renameSheetColumn } = await import('../../server/src/services/column-rename')
const { rerunEnrichmentColumn } = await import('../../server/src/services/enrich-rerun')
const { saveAutorunSettings } = await import('../../server/src/services/autorun-settings')
const { autorunTick } = await import('../../server/src/services/autorun-loop')
const { trashSheet } = await import('../../server/src/services/trash-sheets')
const { getSheetColumns } = await import('../../server/src/lib/sql-helpers')

const FOUND = 'Businesses found'
const ALL = { mode: 'all' as const, status: 'any' as const, test: null, rowIndexes: null }
async function make(b: Record<string, unknown>) {
  const i = localInputOf({ steps: [], ...b }, 'v1')
  if ('error' in i) throw new Error(i.error)
  const m = await createLocalTable(uid, i.ok)
  if (!('ok' in m)) throw new Error(JSON.stringify(m))
  return m.ok
}
const rowsOf = (sheet: string) => db.prepare('SELECT data FROM rows WHERE sheet_id = ? ORDER BY row_index').pluck()
  .all(sheet).map(d => JSON.parse(d as string) as Record<string, string>)
const newestRun = (sheet: string) => JSON.parse(db.prepare(`SELECT config FROM http_runs WHERE sheet_id = ?
  AND setup_only = 0 ORDER BY created_at DESC, rowid DESC LIMIT 1`).pluck().get(sheet) as string).enrichment
const dayCopies = (e: { list: { copy: Array<{ from: string }> } }) =>
  e.list.copy.filter(c => c.from === '').map(({ id: _, ...c }: any) => c)
async function find(t: { id: string }) {
  const e = await estimateFindBusinesses(uid, loadLocal(uid, t.id)!)
  if (!('ok' in e)) throw new Error(JSON.stringify(e))
  return startFindBusinesses(uid, loadLocal(uid, t.id)!, { maxCostUsd: e.ok.highUsd })
}

await ok('Search and Area renamed: a row added by hand is filled in the renamed columns and searched', async () => {
  const t = await make({ business: 'cafes', areas: ['Leeds'], country: 'GB' })
  assert.ok('ok' in await renameSheetColumn(t.searchesSheetId, uid, 'Search', 'Kind'))
  assert.ok('ok' in await renameSheetColumn(t.searchesSheetId, uid, 'Area', 'Place'))
  assert.ok('ok' in appendRows(t.searchesSheetId, uid, [{ Place: 'Hull' }]))
  const out = await find(t)
  assert.ok('ok' in out, JSON.stringify(out))
  // Made ready as seeding takes each row, in the start's background.
  await idle(t.searchesSheetId)
  assert.deepEqual(rowsOf(t.searchesSheetId).map(r => [r.Kind, r.Place, 'Search' in r, 'Area' in r]),
    [['cafes', 'Leeds, United Kingdom', false, false], ['cafes', 'Hull, United Kingdom', false, false]])
  assert.ok(rowsOf(t.searchesSheetId).every(r => r[FOUND]?.startsWith('⏳')), 'both rows taken, none skipped')
})

await ok('First seen renamed: one day copy, into the renamed column; the old name isn\'t added back', async () => {
  const t = await make({ business: 'bakers', areas: ['York'], country: 'GB' })
  assert.ok('ok' in await renameSheetColumn(t.businessesSheetId, uid, 'First seen', 'Found on'))
  const out = await find(t)
  assert.ok('ok' in out, JSON.stringify(out))
  assert.deepEqual(dayCopies(newestRun(t.searchesSheetId)), [{ from: '', to: 'Found on', day: null, stamp: true }])
  const columns = getSheetColumns(t.businessesSheetId, uid)
  assert.ok(columns.includes('Found on') && !columns.includes('First seen'), columns.join())
})

const t = await make({ business: 'plumbers', areas: ['Sydney'], country: 'AU' })
await ok('a rerun from the column\'s menu fills a row added by hand first; each business gets its day', async () => {
  assert.ok('ok' in appendRows(t.searchesSheetId, uid, [{ Area: 'Manly' }]))
  const ask = (estimateOnly: boolean, spendLimitUsd: number | null) => rerunEnrichmentColumn(uid, t.searchesSheetId,
    { column: FOUND, rows: ALL, estimateOnly, spendLimitUsd, rowGeneration: null, callAgain: false })
  const est = await ask(true, null)
  assert.ok('ok' in est && 'estimate' in est.ok, JSON.stringify(est))
  const r = await ask(false, est.ok.estimate.highUsd)
  assert.ok('ok' in r && 'runId' in r.ok, JSON.stringify(r))
  await idle(t.searchesSheetId)
  assert.deepEqual(rowsOf(t.searchesSheetId).map(row => [row.Search, row.Area, row[FOUND]?.slice(0, 1)]),
    [['plumbers', 'Sydney, Australia', '⏳'], ['plumbers', 'Manly, Australia', '⏳']])
  assert.deepEqual(dayCopies(newestRun(t.searchesSheetId)), [{ from: '', to: 'First seen', day: null, stamp: true }])
  db.prepare("UPDATE http_runs SET status = 'completed' WHERE sheet_id = ? AND setup_only = 0").run(t.searchesSheetId)
})

await ok('a row that can\'t be made ready fails the run, not its start, and leaves no ⏳', async () => {
  const s = await make({ business: 'roofers', areas: ['Hobart'], country: 'AU' })
  assert.ok('ok' in appendRows(s.searchesSheetId, uid, [{ Area: 'Launceston' }]))
  // Area made a webhook's raw column: writing it is refused.
  db.prepare(`INSERT INTO webhook_sources (id, user_id, sheet_id, token_hash, raw_column_name)
    VALUES (?, ?, ?, ?, 'Area')`).run(randomUUID(), uid, s.searchesSheetId, randomUUID())
  const out = await find(s)
  assert.ok('ok' in out, JSON.stringify(out))
  await idle(s.searchesSheetId)
  const run = db.prepare(`SELECT status, error_message AS why FROM http_runs WHERE id = ?`).get(out.ok.run_id) as
    { status: string; why: string }
  assert.deepEqual(run, { status: 'failed', why: "The run could not start: Rows in Searches couldn't be made ready: "
    + 'Webhook provenance column(s) cannot be written directly: Area.' })
  assert.deepEqual(rowsOf(s.searchesSheetId).map(r => [r.Search, r.Area, r[FOUND] ?? '']),
    [['roofers', 'Hobart, Australia', ''], [undefined, 'Launceston', '']])
  db.prepare('DELETE FROM webhook_sources WHERE sheet_id = ?').run(s.searchesSheetId)
})

await ok('auto-run of "Businesses found": a row added by hand is filled as the pick takes it', async () => {
  const on = await saveAutorunSettings(uid, t.searchesSheetId, { column: FOUND, enabled: true, where: null,
    dailyCapUsd: 1, dailyRowCap: null }, { hasSecretsScope: false })
  assert.ok('ok' in on, JSON.stringify(on))
  const entry = db.prepare('SELECT id FROM autorun_columns WHERE sheet_id = ? AND status_column = ?').pluck()
    .get(t.searchesSheetId, FOUND) as string
  assert.ok('ok' in appendRows(t.searchesSheetId, uid, [{ Area: 'Bondi' }]))
  await idle(t.searchesSheetId)
  await autorunTick(entry)
  const bondi = rowsOf(t.searchesSheetId)[2]
  assert.deepEqual([bondi.Search, bondi.Area], ['plumbers', 'Bondi, Australia'])
  const auto = db.prepare(`SELECT target_rows FROM http_runs WHERE sheet_id = ? AND autorun_id = ?`).pluck()
    .get(t.searchesSheetId, entry) as string | undefined
  assert.deepEqual(JSON.parse(auto ?? '[]'), [2], 'auto-run took the row')
  assert.ok(bondi[FOUND]?.startsWith('⏳'), JSON.stringify(bondi))
  const off = await saveAutorunSettings(uid, t.searchesSheetId, { column: FOUND, enabled: false, where: null,
    dailyCapUsd: null, dailyRowCap: null }, { hasSecretsScope: false })
  assert.ok('ok' in off, JSON.stringify(off))
})

await ok('the banner\'s view names the table\'s sheets in the trash', async () => {
  const s = await make({ business: 'florists', areas: ['Perth'], country: 'AU', steps: ['reviews'] })
  assert.deepEqual(localBannerView(uid, loadLocal(uid, s.id)!).in_trash, [])
  assert.ok('ok' in trashSheet(uid, s.tableId, s.reviewsSheetId!))
  assert.deepEqual(localBannerView(uid, loadLocal(uid, s.id)!).in_trash, [s.reviewsSheetId])
})

await done()
