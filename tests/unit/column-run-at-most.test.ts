// A column run's columns that can take more rows once an earlier chosen column has run, priced at most
// (services/column-run-estimate.ts), on a migrated throwaway DB with OpenRouter's model list from a stand-in and treg
// served by the repo's mock (tests/mock-treg, started here and stopped by its PID). The sheet: 6 places; an AI column
// "Fit (Output)" filled on the first, a formula "Link" following it, and columns whose "Only run if" reads Link: an
// enrichment "Page" (at most $0.00014 a row), an AI column "Score (Output)", an HTTP API column "Ping", and an AI
// column "Zero (Output)" whose rule passes on no row now.
//   - each is priced at most: as if its rule passed on each empty row, on no more than its rows now plus Fit's 5, at
//     its price for those rows rounded up, with a note saying why; one with no row now gets a price too;
//   - a rule reading only the column's own output is priced on the rows it passes now (its rows are picked first);
//   - an estimate writes nothing;
//   - under max_cost_usd = high_usd + row_most_usd, once Fit has spent all its limit allowed, each later column's
//     spend limit (setup-ceiling.ts) holds its rows at their most;
//   - an enrichment of 6 rows at $0.00014, started under max_cost_usd = its high_usd ($0.0009: to the nearest it was
//     $0.0008, and the run stopped a row short), starts with a run limit that holds all 6 rows.
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import assert from 'node:assert/strict'
import { v4 as uuid } from 'uuid'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const tregPort = await new Promise<number>(resolve => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const p = (s.address() as AddressInfo).port
    s.close(() => resolve(p))
  })
})
const treg = spawn(process.execPath, ['tests/mock-treg/server.mjs', String(tregPort)], { stdio: 'ignore' })
process.on('exit', () => treg.kill())
const TREG = `http://127.0.0.1:${tregPort}`
for (;;) {
  try { if ((await fetch(`${TREG}/health`)).ok) break } catch { /* not up yet */ }
  await sleep(50)
}
process.env.TREG_BASE_URL = TREG
const prices = http.createServer((req, res) => {
  req.resume()
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' })
    const pricing = { prompt: '0.00001', completion: '0.00003' }
    res.end(JSON.stringify({ data: [{ id: 'test/priced', name: 'p', pricing }] }))
  })
})
await new Promise<void>(resolve => prices.listen(0, '127.0.0.1', resolve))
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${(prices.address() as AddressInfo).port}/api/v1`

const { undoKit } = await import('./run-undo-kit')
const { saveTregToken } = await import('../../server/src/services/treg-key')
const { tokenStartEnrichmentRun } = await import('../../server/src/services/enrich-token-run')
const { runColumns } = await import('../../server/src/services/column-run')
const { columnCeilingOf } = await import('../../server/src/services/column-run-estimate')
const { insertSetupRun, loadSetupRun } = await import('../../server/src/services/setup-run-store')
const { stepGate } = await import('../../server/src/services/setup-ceiling')
const { rowsThatFit } = await import('../../server/src/lib/enrich-estimate')
type Input = import('../../server/src/services/column-run-input').ColumnRunInput
type Estimate = import('../../server/src/services/column-run-estimate').ColumnRunEstimate
type Step = import('../../server/src/services/setup-run-store').StepRecord
const { db, uid, ok, done, idle, sheet } = undoKit('column-run-at-most')
console.error = () => {}
saveTregToken(uid, 'treg_mock_unit_team_key')
// Runs started here record their job and call nothing.
createRequire(path.resolve('server/src/queue.ts'))('sidequest').Sidequest.build = () => ({ enqueue: async () => ({}) })

const ROW = 0.00014
const sid = sheet([0, 1, 2, 3, 4, 5].map(i => ({
  Name: `Place ${i}`, Website: `p${i}.example`, 'Fit (Output)': i === 0 ? 'good' : '', Link: i === 0 ? 'good' : '',
  'Self (Output)': i < 3 ? 'done' : '',
})), ['Name', 'Website', 'Fit (Output)', 'Link', 'Score (Output)', 'Ping', 'Zero (Output)', 'Self (Output)'])
const aiRun = (column: string, prompt: string, runIf: string | null) => db.prepare(`INSERT INTO ai_runs (id, sheet_id,
  user_id, column_name, prompt, model, status, total_rows, run_if) VALUES (?,?,?,?,?,'test/priced','completed',6,?)`)
  .run(uuid(), sid, uid, column, prompt, runIf)
aiRun('Fit (Output)', 'Describe /name', null)
aiRun('Score (Output)', 'Rate /name', '{{Link}} is not empty')
aiRun('Zero (Output)', 'Rate /name', '{{Link}} contains "zzz"')
aiRun('Self (Output)', 'Rate /link', '{{Self (Output)}} is empty')
db.prepare(`INSERT INTO formula_columns (id, user_id, sheet_id, column_name, formula, inputs, fill_status)
  VALUES (?,?,?,'Link','{{Fit (Output)}}','["Fit (Output)"]','done')`).run(uuid(), uid, sid)
db.prepare(`INSERT INTO http_runs (id, sheet_id, user_id, config, status, master_column_name, total_rows)
  VALUES (?,?,?,?,'completed','Ping',6)`).run(uuid(), sid, uid, JSON.stringify({
  requestConfig: { url: 'https://example.com/ping?q={{Name}}', method: 'GET', headers: {} }, responseMapping: [],
  previewSize: 5, runIf: '{{Link}} is not empty' }))
// Enrichment columns saved without running (save_only), as their column menu would run them again.
const caller = { userId: uid, tokenId: 'tok-at-most', scopes: new Set(['read', 'write', 'run']) }
for (const [column, runIf] of [['Page', '{{Link}} is not empty'], ['Plain', null]] as const) {
  const saved = await tokenStartEnrichmentRun(caller, { sheet_id: sid, tool_id: 'treg.people.email.find',
    column_name: column, inputs: { full_name: 'Name', domain: 'Website' }, max_cost_per_row_usd: ROW,
    outputs: [{ field: 'email', column_name: `${column} email` }], save_only: true,
    ...(runIf ? { run_if: runIf } : {}) })
  assert.ok('ok' in saved, JSON.stringify(saved))
}
await idle(sid)

const run = async (b: Partial<Input>) => runColumns(uid, sid, { columns: [], mode: 'empty', rowIds: null, where: null,
  estimateOnly: true, maxCostUsd: null, allowUnpriced: false, webhookId: null, ...b }, { hasSecretsScope: true })
const estimate = async (b: Partial<Input>): Promise<Estimate> => {
  const out = await run(b)
  assert.ok('ok' in out && 'estimate' in out.ok, JSON.stringify(out))
  return out.ok.estimate
}
const countOf = (t: string) => db.prepare(`SELECT COUNT(*) FROM ${t}`).pluck().get()
const written = () => JSON.stringify([db.prepare('SELECT total_changes()').pluck().get(),
  ...['setup_runs', 'ai_runs', 'http_runs', 'run_usage'].map(countOf)])
const CHOSEN = ['Fit (Output)', 'Page', 'Score (Output)', 'Ping', 'Zero (Output)']
const before = written()
const e = await estimate({ columns: CHOSEN })
const col = (name: string) => e.columns.find(c => c.column === name)!

await ok('an estimate writes nothing', () => assert.equal(written(), before))

await ok('Fit is priced on its 5 empty rows; the columns whose rule reads Link wait for it', () => {
  assert.deepEqual([col('Fit (Output)').rows, col('Fit (Output)').at_most, col('Fit (Output)').layer], [5, false, 1])
  for (const c of CHOSEN.slice(1)) assert.equal(col(c).layer, 2, c)
})

const GATE = 'At most: its "Only run if" reads columns this run changes, so it may take up to'
await ok('the enrichment whose rule passes on 1 row now: at most 6 rows (1 + Fit\'s 5), $0.00084 rounded up', () => {
  const page = col('Page')
  assert.deepEqual([page.rows, page.at_most, page.high_usd], [6, true, 0.0009], JSON.stringify(page))
  assert.equal(page.note, `${GATE} 6 rows.`)
})

await ok('the AI and HTTP API columns gated on Link are priced at most too; the HTTP API one has no price', () => {
  const score = col('Score (Output)'), ping = col('Ping')
  assert.deepEqual([score.rows, score.at_most], [6, true])
  assert.ok((score.high_usd ?? 0) > 0 && (score.row_most_usd ?? 0) > 0, JSON.stringify(score))
  assert.ok(score.note?.startsWith(`${GATE} 6 rows.`), score.note ?? '')
  assert.deepEqual([ping.rows, ping.at_most, ping.high_usd, ping.sends_requests], [6, true, null, true])
})

await ok('a column whose rule passes on no row now gets a price: at most Fit\'s 5 rows, from $0', () => {
  const zero = col('Zero (Output)')
  assert.deepEqual([zero.rows, zero.at_most, zero.low_usd], [5, true, 0], JSON.stringify(zero))
  assert.ok((zero.high_usd ?? 0) > 0 && (zero.row_most_usd ?? 0) > 0, JSON.stringify(zero))
  assert.ok(zero.note?.startsWith(`${GATE} 5 rows.`), zero.note ?? '')
  // The same price a row as Score: 5 of its 6 rows.
  const score = col('Score (Output)').high_usd!
  assert.ok(zero.high_usd! <= score && zero.high_usd! >= score * 0.8)
})

await ok('the totals: high ends summed and rounded up, row most summed to the micro-dollar', () => {
  const sum = e.columns.reduce((n, c) => n + (c.high_usd ?? 0), 0)
  assert.ok(e.high_usd >= sum - 1e-12 && e.high_usd - sum < 0.0001, `${e.high_usd} vs ${sum}`)
  const most = e.columns.reduce((n, c) => n + (c.row_most_usd ?? 0), 0)
  assert.ok(e.row_most_usd >= most - 1e-12 && e.row_most_usd - most < 0.000001, `${e.row_most_usd} vs ${most}`)
})

await ok('a rule reading only its own output: priced on the rows it passes now, not at most', async () => {
  const own = await estimate({ columns: ['Fit (Output)', 'Self (Output)'], mode: 'all' })
  const self = own.columns.find(c => c.column === 'Self (Output)')!
  assert.deepEqual([self.layer, self.rows, self.at_most], [2, 3, false], JSON.stringify(self))
})

await ok('under max_cost_usd = high_usd + row_most_usd, each later column\'s limit holds its rows', async () => {
  const max = Math.ceil((e.high_usd + e.row_most_usd) * 1e6 - 1e-6) / 1e6
  const checked = await estimate({ columns: CHOSEN, maxCostUsd: max })
  assert.equal((checked as { over_ceiling?: boolean }).over_ceiling, false)
  const ceiling = columnCeilingOf(e, { maxCostUsd: max, allowUnpriced: false })
  const rec = insertSetupRun({ userId: uid, sheetId: sid, setupId: null, setupName: 'Run columns', targetRowIds: null,
    allowSecrets: true, autoRun: false, plan: { spec: { v: 1, inputs: [], keys: [], steps: [] },
      layers: e.columns.map(c => c.layer - 1), ceiling, columns: { mode: 'empty', where: null,
        steps: e.columns.map(c => ({ column: c.column, kind: c.kind, writes: [c.column], between: [] })) } } })
  // Fit ran and spent all its limit let it: its high end and its row most (none of it is left for the others).
  const fit = uuid(), f = col('Fit (Output)')
  db.prepare(`INSERT INTO ai_runs (id, sheet_id, user_id, column_name, prompt, model, status)
    VALUES (?,?,?,'Fit (Output)','p','test/priced','completed')`).run(fit, sid, uid)
  db.prepare('UPDATE run_usage SET ai_cost_usd = ? WHERE run_id = ?').run(f.high_usd! + f.row_most_usd!, fit)
  const steps: Step[] = e.columns.map(c => (c.column === 'Fit (Output)'
    ? { state: 'done', kind: 'ai', runId: fit } : { state: 'waiting' }))
  for (const c of e.columns.filter(x => x.layer === 2 && !x.sends_requests)) {
    const gate = stepGate(loadSetupRun(rec)!, e.columns.indexOf(c), steps)
    assert.ok('limitUsd' in gate && gate.limitUsd !== null, `${c.column}: ${JSON.stringify(gate)}`)
    assert.ok(gate.limitUsd >= c.high_usd! + (c.row_most_usd ?? 0) - 1e-9, `${c.column}: ${gate.limitUsd}`)
    if (c.column === 'Page') assert.ok(rowsThatFit(gate.limitUsd, 0, ROW) >= 6, `Page: ${gate.limitUsd}`)
  }
})

await ok('an enrichment of 6 rows at $0.00014 under max_cost_usd = its high_usd starts with all 6 rows in its limit',
  async () => {
    const plain = await estimate({ columns: ['Plain'], mode: 'all' })
    assert.deepEqual([plain.high_usd, plain.row_most_usd, plain.columns[0].rows], [0.0009, 0, 6])
    const started = await run({ columns: ['Plain'], mode: 'all', estimateOnly: false, maxCostUsd: plain.high_usd })
    assert.ok('ok' in started && 'setup_run' in started.ok, JSON.stringify(started))
    await idle(sid)
    const config = db.prepare(`SELECT config FROM http_runs WHERE sheet_id = ? AND master_column_name = 'Plain'
      ORDER BY rowid DESC LIMIT 1`).pluck().get(sid) as string
    const limit = (JSON.parse(config) as { enrichment: { spendLimitUsd: number } }).enrichment.spendLimitUsd
    assert.ok(limit >= 6 * ROW - 1e-12, `the run limit ${limit}`)
    assert.equal(rowsThatFit(limit, 0, ROW), 6)
  })

prices.close()
treg.kill()
done()
