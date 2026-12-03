// First seen on Hiring signals' and Social research's searches (services/hiring-check.ts, social-find.ts,
// lib/list-day-copy.ts) against the repo's mock treg, the job queue only recording (no search runs):
//   - First seen renamed (Roles, a Posts sheet): a check or Find posts keeps one day copy, into the renamed column,
//     and the old name isn't added back (the create marks the copy, `stamp`, and a rename keeps the mark);
//   - a Social research search set up before v0.8.55 (a fixed First seen), run again from its column's menu: its run
//     writes each post's own day (lib/social/search-copies.ts), in the column as it is named now;
//   - setups as released (3d31a549: no mark, a fixed First seen), First seen renamed, an asker's own fixed copy beside
//     it (a Source, a Platform): a hiring check and Find posts find the renamed copy by its shape and mark it, the
//     asker's copy stays, and no First seen column comes back (lib/list-day-copy.ts, lib/old-day-copy.ts); a hiring
//     search run again from its column's menu copies as it was saved, and adds no column either.
import assert from 'node:assert/strict'
import { tregKit } from './token-replay-treg-kit'
const kit = await tregKit('first-seen-copies')
const { db, uid, ok, done } = kit
const { parseHiringInput } = await import('../../server/src/lib/hiring/input')
const { createHiringTable } = await import('../../server/src/services/hiring-create')
const { estimateHiringCheck, startHiringCheck } = await import('../../server/src/services/hiring-check')
const { hiringFor } = await import('../../server/src/services/hiring-store')
const { socialInputOf } = await import('../../server/src/lib/social/input')
const { createSocialTable } = await import('../../server/src/services/social-create')
const { estimateFindPosts, startFindPosts } = await import('../../server/src/services/social-find')
const { loadSocial } = await import('../../server/src/services/social-store')
const { renameSheetColumn } = await import('../../server/src/services/column-rename')
const { rerunEnrichmentColumn } = await import('../../server/src/services/enrich-rerun')
const { getSheetColumns } = await import('../../server/src/lib/sql-helpers')
const { SEARCH_COLUMNS } = await import('../../server/src/lib/hiring/names')

const ALL = { mode: 'all' as const, status: 'any' as const, test: null, rowIndexes: null }
const runConfig = (id: string) => JSON.parse(db.prepare('SELECT config FROM http_runs WHERE id = ?').pluck()
  .get(id) as string).enrichment
const dayCopies = (e: { list: { copy: Array<{ from: string }> } }) =>
  e.list.copy.filter(c => c.from === '').map(({ id: _, ...c }: any) => c)
// Every list setup of a Searches sheet rewritten as a release before the mark saved it.
const asReleased = (sheetId: string, copy: unknown[]) => db.prepare(`UPDATE http_runs
  SET config = json_set(config, '$.enrichment.list.copy', json(?))
  WHERE sheet_id = ? AND json_extract(config, '$.enrichment.list') IS NOT NULL`).run(JSON.stringify(copy), sheetId)
async function hiring(role: string) {
  const input = parseHiringInput({ roles: [role], country: 'US' })
  assert.ok(typeof input === 'object')
  const made = await createHiringTable(uid, input)
  assert.ok('ok' in made, JSON.stringify(made))
  await kit.idle(made.ok.searchesSheetId)
  return made.ok
}
async function social(topic: string) {
  const i = socialInputOf({ topic, platforms: ['tiktok'] }, 'v1')
  if ('error' in i) throw new Error(i.error)
  const m = await createSocialTable(uid, i.ok)
  if (!('ok' in m)) throw new Error(JSON.stringify(m))
  return m.ok
}

await ok('a hiring check after First seen is renamed on Roles: one day copy, into the renamed column', async () => {
  const t = await hiring('SDR')
  assert.ok('ok' in await renameSheetColumn(t.rolesSheetId, uid, 'First seen', 'Found on'))
  const e = await estimateHiringCheck(uid, hiringFor(uid, t.id)!, { timeZone: 'UTC' })
  assert.ok(!('fail' in e), JSON.stringify(e))
  const c = await startHiringCheck(uid, hiringFor(uid, t.id)!, { timeZone: 'UTC', maxCostUsd: e.estimate.highUsd })
  assert.ok('ok' in c, JSON.stringify(c))
  assert.deepEqual(dayCopies(runConfig(c.ok.runId!)), [{ from: '', to: 'Found on', value: c.ok.label, stamp: true }])
  const columns = getSheetColumns(t.rolesSheetId, uid)
  assert.ok(columns.includes('Found on') && !columns.includes('First seen'), columns.join())
})

await ok('Find posts after First seen is renamed on a Posts sheet: one day copy, into the renamed column', async () => {
  const t = await social('morning routine')
  const posts = t.postsSheets.tiktok!
  assert.ok('ok' in await renameSheetColumn(posts, uid, 'First seen', 'Found on'))
  const e = await estimateFindPosts(uid, loadSocial(uid, t.id)!)
  assert.ok('ok' in e, JSON.stringify(e))
  const out = await startFindPosts(uid, loadSocial(uid, t.id)!, { maxCostUsd: e.ok.highUsd, timeZone: 'UTC' })
  assert.ok('ok' in out, JSON.stringify(out))
  assert.deepEqual(dayCopies(runConfig(out.ok.runs[0].run_id)), [{ from: '', to: 'Found on', day: 'UTC', stamp: true }])
  const columns = getSheetColumns(posts, uid)
  assert.ok(columns.includes('Found on') && !columns.includes('First seen'), columns.join())
})

await ok('a search set up before v0.8.55, run again from its column\'s menu: each post gets its own day', async () => {
  const t = await social('evening routine')
  const column = 'TikTok posts found'
  // As v0.8.54 saved it: a fixed First seen (the day of the last Find posts), here renamed since, and a Platform
  // the asker added.
  asReleased(t.searchesSheetId, [{ id: 'c1', from: 'Search words', to: 'Search' },
    { id: 'c2', from: '', to: 'First seen', value: '2026-11-20' }, { id: 'c3', from: '', to: 'Platform', value: 'TT' }])
  assert.ok('ok' in await renameSheetColumn(t.postsSheets.tiktok!, uid, 'First seen', 'Seen on'))
  const ask = (estimateOnly: boolean, spendLimitUsd: number | null) => rerunEnrichmentColumn(uid, t.searchesSheetId,
    { column, rows: ALL, estimateOnly, spendLimitUsd, rowGeneration: null, callAgain: true })
  const est = await ask(true, null)
  assert.ok('ok' in est && 'estimate' in est.ok, JSON.stringify(est))
  const r = await ask(false, est.ok.estimate.highUsd)
  assert.ok('ok' in r && 'runId' in r.ok, JSON.stringify(r))
  assert.deepEqual(dayCopies(runConfig(r.ok.runId)), [{ from: '', to: 'Seen on', day: null, stamp: true },
    { from: '', to: 'Platform', value: 'TT' }])
  assert.ok(!getSheetColumns(t.postsSheets.tiktok!, uid).includes('First seen'))
})

await ok('as released, First seen renamed, Source added: its menu rerun and a check add no column', async () => {
  const t = await hiring('Account Executive')
  asReleased(t.searchesSheetId, [{ id: 'c1', from: SEARCH_COLUMNS.role, to: 'Search' },
    { id: 'c2', from: '', to: 'First seen', value: '2026-11-30' }, { id: 'c3', from: '', to: 'Source', value: 'LI' }])
  assert.ok('ok' in await renameSheetColumn(t.rolesSheetId, uid, 'First seen', 'Found on'))
  // Its column's menu: the copies as saved.
  const ask = (estimateOnly: boolean, spendLimitUsd: number | null) => rerunEnrichmentColumn(uid, t.searchesSheetId,
    { column: SEARCH_COLUMNS.status, rows: ALL, estimateOnly, spendLimitUsd, rowGeneration: null, callAgain: true })
  const est = await ask(true, null)
  assert.ok('ok' in est && 'estimate' in est.ok, JSON.stringify(est))
  const r = await ask(false, est.ok.estimate.highUsd)
  assert.ok('ok' in r && 'runId' in r.ok, JSON.stringify(r))
  assert.deepEqual(dayCopies(runConfig(r.ok.runId)), [{ from: '', to: 'Found on', value: '2026-11-30' },
    { from: '', to: 'Source', value: 'LI' }])
  await kit.idle(t.searchesSheetId)
  db.prepare("UPDATE http_runs SET status = 'completed' WHERE sheet_id = ?").run(t.searchesSheetId)
  // A check: the renamed copy found by its shape and marked, the Source the asker's.
  const e = await estimateHiringCheck(uid, hiringFor(uid, t.id)!, { timeZone: 'UTC' })
  assert.ok(!('fail' in e), JSON.stringify(e))
  const c = await startHiringCheck(uid, hiringFor(uid, t.id)!, { timeZone: 'UTC', maxCostUsd: e.estimate.highUsd })
  assert.ok('ok' in c, JSON.stringify(c))
  assert.deepEqual(dayCopies(runConfig(c.ok.runId!)), [{ from: '', to: 'Source', value: 'LI' },
    { from: '', to: 'Found on', value: c.ok.label, stamp: true }])
  assert.ok(!getSheetColumns(t.rolesSheetId, uid).includes('First seen'))
})

await ok('as released, First seen renamed, Platform added: Find posts marks the renamed copy, adds no column',
  async () => {
    const t = await social('standing desks')
    asReleased(t.searchesSheetId, [{ id: 'c1', from: 'Search words', to: 'Search' },
      { id: 'c2', from: '', to: 'First seen', value: '' }, { id: 'c3', from: '', to: 'Platform', value: 'TikTok' }])
    assert.ok('ok' in await renameSheetColumn(t.postsSheets.tiktok!, uid, 'First seen', 'Seen on'))
    const e = await estimateFindPosts(uid, loadSocial(uid, t.id)!)
    assert.ok('ok' in e, JSON.stringify(e))
    const out = await startFindPosts(uid, loadSocial(uid, t.id)!, { maxCostUsd: e.ok.highUsd, timeZone: 'UTC' })
    assert.ok('ok' in out, JSON.stringify(out))
    assert.deepEqual(dayCopies(runConfig(out.ok.runs[0].run_id)), [{ from: '', to: 'Platform', value: 'TikTok' },
      { from: '', to: 'Seen on', day: 'UTC', stamp: true }])
    assert.ok(!getSheetColumns(t.postsSheets.tiktok!, uid).includes('First seen'))
  })

await done()
