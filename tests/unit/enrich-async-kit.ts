// Over 200 lines: the one stubbed treg (a file tool and an inline tool, their call records), file host and sheet that
// every enrich-async-*.test.ts builds on; split, each piece would need the others' state.
// Shared by the tests of tools that answer later through a real enrichment run (services/enrich-runner.ts,
// enrich-async-*.ts). treg is a stubbed fetch that keeps jobs by id and replays a start's key as treg does (until
// forgetKeys, as after its 24 h window); the provider's file host is a local server reached by name through the
// e2e net shim, the SSRF guard untouched. Import it first: it sets the env the server modules read.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import { v4 as uuid } from 'uuid'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }
process.env.ENRICH_ASYNC_PART_ROWS = '2'

export const files = new Map<string, string>()
export const fileHits: Array<{ url: string; auth: string | undefined }> = []
const host = http.createServer((req, res) => {
  fileHits.push({ url: req.url ?? '', auth: req.headers.authorization })
  const body = files.get((req.url ?? '').split('?')[0])
  res.writeHead(body === undefined ? 404 : 200, { 'content-type': 'text/csv' })
  res.end(body ?? 'missing')
})
await new Promise<void>(resolve => host.listen(0, '127.0.0.1', resolve))
export const port = (host.address() as { port: number }).port
process.env.E2E_RECEIVER_PORT = String(port)
await import('../e2e/net-shim.cjs')

const { leadsCsv } = await import('../mock-treg/leads-csv.mjs')
export const detail = (id: string) =>
  JSON.parse(fs.readFileSync(`tests/mock-treg/fixtures/catalog/endpoints/${id}.json`, 'utf8'))

// treg, stubbed. A job: its hold, polls, status, how it ends, its results and its start's call id.
type Job = { id: string; hold: number; polls: number; status: string; outcome: string; rows: number; call: string }
export const jobs = new Map<string, Job>()
const keys = new Map<string, { call: string; job: string; cost: number }>()
export const sent: Array<{ path: string; query: string; key: string | null; body: string | null }> = []
export const treg = {
  asyncPolls: 1, outcome: 'completed', rows: 5, pendingWaterfall: false, recordGone: false, settlePending: false,
  resultsCost: 0, statusCost: 0, statusFails: false, statusPending: 0, startUnmetered: false,
  // An answer the inline tool's status check gets instead of the job's (a 404 for a job treg forgot, a 410).
  statusReply: null as { status: number; body: unknown; tregError?: boolean } | null,
  inlineResults: { email: 'office@acme.example' } as Record<string, unknown>,
}
export const forgetKeys = () => keys.clear()
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
const free = () => ({ 'x-treg-call-id': uuid(), 'x-treg-cost-micro': '0' })
const going = (j: Job) => j.status === 'queued' || j.status === 'running'
// A poll moves a job on: running, then its outcome after asyncPolls checks.
const advance = (j: Job) => { j.polls++; if (going(j)) j.status = j.polls > treg.asyncPolls ? j.outcome : 'running' }

// startUnmetered: treg answers with no call id and no cost (nothing for the ledger), replays included.
function start(key: string | null, hold: number, rows: number, answer: (j: Job) => unknown): Response {
  const seen = key ? keys.get(key) : undefined
  const meta = (h: Record<string, string>) => (treg.startUnmetered ? {} : h)
  if (seen) {
    return json(202, answer(jobs.get(seen.job)!), meta({ 'x-treg-call-id': seen.call, 'x-treg-cost-micro': '0',
      'x-treg-original-cost-micro': String(seen.cost), 'x-treg-idempotent-replay': 'true' }))
  }
  const job: Job = { id: uuid(), hold, polls: 0, status: 'queued', outcome: treg.outcome, rows, call: uuid() }
  jobs.set(job.id, job)
  if (key) keys.set(key, { call: job.call, job: job.id, cost: hold })
  return json(202, answer(job), meta({ 'x-treg-call-id': job.call, 'x-treg-cost-micro': String(hold) }))
}

globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input))
  const headers = (init?.headers ?? {}) as Record<string, string>
  const key = headers['Idempotency-Key'] ?? null
  const body = typeof init?.body === 'string' ? init.body : null
  sent.push({ path: url.pathname, query: url.search, key, body })
  // Every treg call carries the key: a check sent without it would pause the run as a refused key.
  if (headers['X-Treg-Token'] !== 'treg_test_key') return json(401, { detail: 'Not authenticated' })
  // A start's call record (GET /calls/<id>): the settled charge, beside the member's details.
  const record = /^\/calls\/([^/]+)$/.exec(url.pathname)
  if (record) {
    if (record[1].startsWith('w-')) {
      return json(200, { async_task: { status: 'released', reserved_micro: 5000, settled_micro: 0 },
        call: { member_email: 'member@example.com' } })
    }
    const job = [...jobs.values()].find(j => j.call === record[1])
    if (!job || treg.recordGone) return json(404, { detail: 'call not found' })
    const done = !going(job) && !treg.settlePending
    const micro = job.status === 'failed' ? 0 : Math.min(job.rows, job.hold / 1900) * 1900
    return json(200, { call: { cost_charged_micro: done ? micro : 0, member_email: 'member@example.com' },
      async_task: { status: done ? (micro ? 'settled' : 'released') : 'pending', reserved_micro: job.hold,
        settled_micro: done ? micro : null }, charged_micro: done ? micro : 0 })
  }
  const tool = decodeURIComponent(url.pathname.slice('/call/'.length))
  if (treg.pendingWaterfall) {
    return json(202, { output: {}, _treg: { outcome: 'pending', reserved_micro: 5000, charged_micro: null } },
      { 'x-treg-call-id': `w-${sent.length}`, 'x-treg-cost-micro': '5000' })
  }
  if (tool === 'mapsdata.web.scrape.job.start') {
    const leads = JSON.parse(body ?? '{}').total_limit
    return start(key, leads * 1900, treg.rows, j => ({ id: j.id, status: 'queued', email_count: 0 }))
  }
  if (tool === 'acme.people.email.verify') {
    return start(key, 1900, 1, j => ({ item: { _id: j.id, status: 'NONE' } }))
  }
  if (tool === 'acme.search.results.read') {
    const job = jobs.get(JSON.parse(body ?? '{}').id)!
    if (treg.statusFails) return json(502, { detail: 'provider down' }, free())
    // The provider's "still going" answer, passed through (apollo's phone check answers so); another answer.
    if (treg.statusPending > 0) {
      treg.statusPending--
      return json(404, { error_code: 'result_pending', retry_after_seconds: 10 }, free())
    }
    const r = treg.statusReply
    if (r) return json(r.status, r.body, { ...free(), ...(r.tregError ? { 'x-treg-error': '1' } : {}) })
    advance(job)
    const status = job.status === 'completed' ? 'FOUND' : job.status === 'failed' ? 'BAD_INPUT' : 'IN_PROGRESS'
    return json(200, { items: [{ _id: job.id, status, results: status === 'FOUND' ? treg.inlineResults : {} }] },
      free())
  }
  const job = jobs.get(url.searchParams.get('job_id') ?? '')!
  if (tool === 'mapsdata.web.scrape.job.status') {
    if (treg.statusFails) return json(502, { detail: 'provider down' }, free())
    advance(job)
    return json(200, { id: job.id, status: job.status, email_count: job.rows,
      download_urls: { csv: `https://files.example.com/${job.id}.csv?X-Amz-Signature=secret` } },
    { ...free(), 'x-treg-cost-micro': String(treg.statusCost) })
  }
  files.set(`/maps/${job.id}.csv`, leadsCsv(job.rows))
  return json(200, { url: `http://files.cubex-e2e.invalid:${port}/maps/${job.id}.csv?X-Amz-Signature=secret`,
    format: 'csv', filename: 'Plumber.csv' },
  { 'x-treg-call-id': uuid(), 'x-treg-cost-micro': String(treg.resultsCost) })
}) as typeof fetch

export const { db } = await import('../../server/src/lib/db')
const { runMigrations } = await import('../../server/src/db/migrate')
export const { saveTregToken, setDailyLimitMicro } = await import('../../server/src/services/treg-key')
const { setReuseDays } = await import('../../server/src/services/enrich-reuse')
export const { processEnrichmentRun } = await import('../../server/src/services/enrich-runner')
export const { addListItems } = await import('../../server/src/services/enrich-list-add')
export const { PLACEHOLDER } = await import('../../server/src/lib/placeholder-cells')
const { normalizeTool } = await import('../../server/src/lib/enrich-tool')
const { readAsyncSpec } = await import('../../server/src/lib/enrich-async')
const { asyncToolOf } = await import('../../server/src/lib/enrich-async-tool')
const { requestToolOf } = await import('../../server/src/lib/enrich-run-config')
export type HTTPRunRow = import('../../server/src/services/http-runner-status').HTTPRunRow
export type EnrichRunConfig = import('../../server/src/lib/enrich-run-config').EnrichRunConfig
type AsyncSpec = import('../../server/src/lib/enrich-async').AsyncSpec

runMigrations()
let failures = 0
// A failed case is reset after, so the next starts clean (its rows would clash with the next case's).
export async function ok(name: string, fn: () => Promise<void> | void): Promise<void> {
  try { await fn(); console.log(`  ok - ${name}`) } catch (err) {
    failures++; console.error(`  FAIL - ${name}:`, err); reset()
  }
}
export function finish(name: string): void {
  host.close()
  if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1) }
  console.log(`\nall ${name} checks passed`)
}

export const uid = uuid(), tid = uuid(), sid = uuid(), dest = uuid()
db.prepare('INSERT INTO users (id,password_hash) VALUES (?,?)').run(uid, 'x')
db.prepare('INSERT INTO tables (id,user_id,name) VALUES (?,?,?)').run(tid, uid, 'T')
db.prepare('INSERT INTO sheets (id,table_id,user_id,name,column_order) VALUES (?,?,?,?,?)')
  .run(sid, tid, uid, 'Searches', JSON.stringify(['Query', 'Leads', 'Maps', 'Email']))
db.prepare('INSERT INTO sheets (id,table_id,user_id,name,column_order) VALUES (?,?,?,?,?)')
  .run(dest, tid, uid, 'Leads', JSON.stringify(['Name', 'Email']))
saveTregToken(uid, 'treg_test_key')
setReuseDays(uid, 0)

const startDetail = detail('mapsdata.web.scrape.job.start')
const spec = (readAsyncSpec(startDetail.endpoint.async) as { spec: AsyncSpec }).spec
const tool = normalizeTool(startDetail)!
const made = asyncToolOf(spec, detail('mapsdata.web.scrape.job.status'), detail('mapsdata.web.scrape.job.results'))
if ('why' in made) throw new Error(made.why)
// The Maps scrape: a CSV file of leads, added as rows of Leads.
export const config: EnrichRunConfig = {
  requestConfig: { method: 'POST', url: 'https://treg.to/call/mapsdata.web.scrape.job.start', headers: {},
    body: JSON.stringify({ query: '{{Query}}', total_limit: '{{Leads}}' }) },
  responseMapping: [], previewSize: 5,
  enrichment: {
    v: 1, toolId: tool.id, toolName: 'Maps', kind: 'single', preset: null, toolSnapshot: requestToolOf(tool),
    providerNames: {}, route: { prefer: [], exclude: [], stopAtFirst: false }, cleanDomains: true, fresh: false,
    maxCostPerRowUsd: 0.02, spendLimitUsd: 10, rows: { mode: 'all', test: null, where: [] }, email: null,
    list: { destSheetId: dest, itemsPath: '$.results', provider: null, maxItems: 100000, copy: [], dedupe: null,
      fields: [{ path: '$.name', columnName: 'Name' }, { path: '$.email', columnName: 'Email' }] },
    async: made.tool,
  },
}
// An email check that answers later with its verdict inline in the status answer (as icypeas' does).
const inlineSpec: AsyncSpec = {
  idFrom: 'item._id', poll: { toolId: 'acme.search.results.read', param: { in: 'body', name: 'id' } },
  status: { path: 'items.0.status', progress: ['NONE', 'IN_PROGRESS'], success: ['FOUND'], failure: ['BAD_INPUT'],
    billedFailure: [] },
  result: { path: 'items.0.results' }, intervalS: 15, maxAgeS: 86400,
  pending: { status: 404, path: 'error_code', equals: 'result_pending' },
}
export const inlineConfig: EnrichRunConfig = {
  requestConfig: { method: 'POST', url: 'https://treg.to/call/acme.people.email.verify', headers: {},
    body: JSON.stringify({ email: '{{Query}}' }) },
  responseMapping: [{ columnName: 'Email', jsonPath: '$.email' }], previewSize: 5,
  enrichment: {
    ...config.enrichment, toolId: 'acme.people.email.verify', toolName: 'Check', list: undefined,
    toolSnapshot: {
      ...config.enrichment.toolSnapshot, id: 'acme.people.email.verify', identitySets: [],
      inputs: config.enrichment.toolSnapshot.inputs.filter(i => i.name === 'query').map(i => ({ ...i, name: 'email' })),
    },
    async: { spec: inlineSpec, pollMethod: 'POST', fetch: null, file: null },
  },
}

// A new run of the Maps column: one run of a column is live at a time (the active-run 409), so an earlier live one
// has ended (a rerun after a cancel; a resume keeps its run). Another column's live run is made with liveRun.
export function newRun(cfg: EnrichRunConfig = config, tokenId: string | null = null): HTTPRunRow {
  db.prepare(`UPDATE http_runs SET status = 'cancelled' WHERE sheet_id = ? AND master_column_name = 'Maps'
    AND status IN ('pending', 'running', 'paused')`).run(sid)
  const runId = uuid()
  db.prepare(`INSERT INTO http_runs (id,sheet_id,user_id,master_column_name,config,status,total_rows,processed_rows,
    worker_generation,dest_sheet_id,access_token_id) VALUES (?,?,?,?,?,'running',1,0,1,?,?)`)
    .run(runId, sid, uid, 'Maps', JSON.stringify(cfg), cfg.enrichment.list ? dest : null, tokenId)
  return db.prepare('SELECT * FROM http_runs WHERE id = ?').get(runId) as HTTPRunRow
}
export const pass = (run: HTTPRunRow, cfg: EnrichRunConfig = config) => processEnrichmentRun(run, cfg, 1, null)
export const addRow = (i: number, leads: number, query = 'Plumber') => {
  const id = uuid()
  db.prepare('INSERT INTO rows (id,sheet_id,user_id,row_index,data) VALUES (?,?,?,?,?)')
    .run(id, sid, uid, i, JSON.stringify({ Query: query, Leads: String(leads), Maps: PLACEHOLDER }))
  return id
}
export const again = (rowId: string) =>
  db.prepare('UPDATE rows SET data = json_set(data, \'$.Maps\', ?) WHERE id = ?').run(PLACEHOLDER, rowId)
export const cell = (rowId: string) =>
  JSON.parse(db.prepare('SELECT data FROM rows WHERE id = ?').pluck().get(rowId) as string)
export type JobRow = {
  id: string; run_id: string; start_run_id: string; state: string; outcome: string | null; settled_micro: number | null;
  reserved_micro: number; job_id: string; idempotency_key: string; started_at: number; start_call_id: string
}
export const jobOf = (rowId: string) => db.prepare(`SELECT * FROM enrichment_async_jobs WHERE row_id = ?
  ORDER BY started_at DESC, rowid DESC`).get(rowId) as JobRow
export const jobsOf = (rowId: string) => db.prepare(`SELECT * FROM enrichment_async_jobs WHERE row_id = ?
  ORDER BY rowid`).all(rowId) as JobRow[]
export const due = () => db.prepare('UPDATE enrichment_async_jobs SET next_check_at = 0').run()
export const spentToday = () => db.prepare(
  'SELECT IFNULL(SUM(spent_micro), 0) FROM enrich_daily_spend WHERE user_id = ?').pluck().get(uid) as number
export const ledgerSum = () => db.prepare('SELECT IFNULL(SUM(cost_micro), 0) FROM enrichment_calls WHERE user_id = ?')
  .pluck().get(uid) as number
export const starts = (toolSuffix = 'job.start') => sent.filter(s => s.path.endsWith(toolSuffix)).length
export const runStatus = (runId: string) =>
  db.prepare('SELECT status, pause_reason FROM http_runs WHERE id = ?').get(runId) as
    { status: string; pause_reason: string | null }
export const reset = () => {
  db.prepare('DELETE FROM rows WHERE sheet_id IN (?, ?)').run(sid, dest)
  db.prepare('UPDATE http_runs SET status = \'completed\' WHERE status IN (\'running\', \'pending\', \'paused\')').run()
  db.prepare('DELETE FROM enrichment_list_items').run()
  Object.assign(treg, { asyncPolls: 1, outcome: 'completed', rows: 5, pendingWaterfall: false, recordGone: false,
    settlePending: false, resultsCost: 0, statusCost: 0, statusFails: false, statusPending: 0, statusReply: null,
    startUnmetered: false })
  sent.length = 0
}
// Runs passes until the run has nothing left to wait for (each check made due at once).
export async function untilDone(run: HTTPRunRow, cfg: EnrichRunConfig = config, most = 8): Promise<void> {
  for (let i = 0; i < most; i++) {
    due()
    if (await pass(run, cfg) === undefined) return
  }
  assert.fail('the run never finished')
}
