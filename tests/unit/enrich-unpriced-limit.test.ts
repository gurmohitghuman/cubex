// An enrichment tool with no listed price (the team's own provider key is billed by its provider) keeps the run limit
// it is started with, and stays within what a setup's ceiling leaves it: its run stops once what treg charges reaches
// that (enrich-holds.test.ts runs one). Both used to be dropped, saying nothing. The most per row can't be used
// without a price: the start and the estimate say so. A run paused at such a limit resumes with a higher one.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { v4 as uuid } from 'uuid'
import { tregKit } from './token-replay-treg-kit'
const kit = await tregKit('enrich-unpriced')
const { ok, done, db, uid } = kit
// An email check with its price left out of the catalog.
const OWN = 'testown.people.email.verify'
const own = JSON.parse(fs.readFileSync(
  'tests/mock-treg/fixtures/catalog/endpoints/millionverifier.people.email.verify.json', 'utf8'))
own.endpoint = { ...own.endpoint, id: OWN, cost: { type: 'per_call', unit: 'call' } }
const realFetch = globalThis.fetch
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) =>
  (String(url) === `${process.env.TREG_BASE_URL}/catalog/endpoints/${OWN}`
    ? new Response(JSON.stringify(own), { status: 200, headers: { 'content-type': 'application/json' } })
    : realFetch(url, init))) as typeof fetch
const { buildEnrichmentConfig } = await import('../../server/src/services/enrich-run-build')
const { parseEnrichRunInput } = await import('../../server/src/lib/enrich-run-input')
const { resumeEnrichmentRun } = await import('../../server/src/services/enrich-run-status')

async function build(limits: Record<string, unknown>, ceiling: number | null = null, toolId = OWN) {
  const parsed = parseEnrichRunInput({ toolId, columnName: 'Check', inputs: { email: { column: 'Email' } },
    rows: { mode: 'all', status: 'any' }, outputs: [], ...limits })
  assert.ok('ok' in parsed, JSON.stringify(parsed))
  const out = await buildEnrichmentConfig({ ...parsed.ok, spendCeilingUsd: ceiling }, ['Email'], 10)
  assert.ok('ok' in out, JSON.stringify(out))
  const { maxCostPerRowUsd, spendLimitUsd } = out.ok.enrichment
  return { row: maxCostPerRowUsd, run: spendLimitUsd, notes: out.ignored ?? [], config: out.ok }
}

await ok('no price: the run limit asked for is kept, a ceiling lowers it, none asked for stays none', async () => {
  const limits = async (...a: Parameters<typeof build>) => { const b = await build(...a); return [b.row, b.run] }
  assert.deepEqual(await limits({ spendLimitUsd: 5 }), [null, 5])
  assert.deepEqual(await limits({ spendLimitUsd: 5 }, 2), [null, 2])
  assert.deepEqual(await limits({ spendLimitUsd: 1 }, 2), [null, 1])
  assert.deepEqual(await limits({}, 2), [null, 2])
  assert.deepEqual(await limits({}), [null, null])
})

await ok('no price: a most per row is not used, and the start says so; none given, nothing said', async () => {
  const b = await build({ maxCostPerRowUsd: 0.05, spendLimitUsd: 5 })
  assert.deepEqual([b.row, b.run], [null, 5])
  assert.equal(b.notes.length, 1)
  assert.match(b.notes[0], /^treg lists no price for this tool .* the most per row \(\$0\.05\) isn't used\./)
  assert.deepEqual((await build({ spendLimitUsd: 5 })).notes, [])
})

await ok('a priced tool keeps both, sized as before', async () => {
  const priced = 'millionverifier.people.email.verify'
  const b = await build({ maxCostPerRowUsd: 0.05 }, null, priced)
  assert.deepEqual([b.row, b.run, b.notes], [0.05, 0.5, []])
  assert.equal((await build({ maxCostPerRowUsd: 0.05 }, 0.2, priced)).run, 0.2)
})

await ok('paused at its limit, it resumes with a higher one; one started without a limit has none', async () => {
  const sid = kit.sheet(['Email'], [{ Email: 'ada@acme.example' }])
  const paused = async (limits: Record<string, unknown>) => {
    const id = uuid()
    db.prepare(`INSERT INTO http_runs (id, sheet_id, user_id, config, status, pause_reason, master_column_name)
      VALUES (?,?,?,?,'paused','spend_limit','Check')`)
      .run(id, sid, uid, JSON.stringify((await build(limits)).config))
    return id
  }
  const limited = await paused({ spendLimitUsd: 5 })
  const out = await resumeEnrichmentRun(limited, uid, 8)
  assert.ok(!('fail' in out), JSON.stringify(out))
  assert.equal(db.prepare("SELECT json_extract(config, '$.enrichment.spendLimitUsd') FROM http_runs WHERE id = ?")
    .pluck().get(limited), 8)
  const none = await resumeEnrichmentRun(await paused({}), uid, 8)
  assert.ok('fail' in none && /no run limit/.test(none.message), JSON.stringify(none))
})

await ok("treg prices an auto-run's tool now: its room is read again at the price, then it starts", async () => {
  const { prepareAutorunRun } = await import('../../server/src/services/autorun-start')
  const { config } = await build({ outputs: [{ key: 'v', path: '$.result', columnName: 'Result' }] }, null,
    'millionverifier.people.email.verify')
  const old = { ...config, enrichment: { ...config.enrichment, maxCostPerRowUsd: null, spendLimitUsd: null } }
  const sid = kit.sheet(['Email', 'Check', 'Result'], [{ Email: 'ada@acme.example' }])
  const entry = { id: uuid(), user_id: uid, sheet_id: sid, status_column: 'Check', run_if: null,
    daily_cap_micro: 500_000 }
  const prepare = (repriced: boolean, left = 0.5) => prepareAutorunRun(entry as never, {} as never, old as never,
    { where: [], columns: ['Email', 'Check', 'Result'] } as never, 5, left, repriced)
  assert.ok('repriced' in await prepare(false))
  // Also with less left today than a row costs now: the room says so (and lifts by itself), not a setup to fix.
  const tight = await prepare(false, 0.000001)
  assert.ok('repriced' in tight, JSON.stringify(tight))
  const again = await prepare(true)
  assert.ok('ok' in again, JSON.stringify(again))
  const e = (again.ok.config as typeof config).enrichment
  assert.ok((e.maxCostPerRowUsd ?? 0) > 0 && e.spendLimitUsd === 0.5, JSON.stringify(e))
})

done()
