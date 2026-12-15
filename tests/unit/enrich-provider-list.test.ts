// Over 200 lines: one stand-in treg serves every case of the provider list, from the pure rule to recalled runs.
// A waterfall asks only the providers in its list (lib/enrich-provider-list.ts), against the repo's mock treg
// (its captured catalog). Without a list it asks every provider, and its route headers are byte for byte what
// they were before lists (so older columns, setups and keys are unchanged). An agent's provider_order is the list.
// A start freezes the list it read (route.only, a verified email's verifyOnly, a waterfall step's and check's
// choices), so a rerun excludes a provider treg added since. Setups and the agent view carry the list.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import { spawn } from 'node:child_process'
import type { AddressInfo } from 'node:net'
import { passed } from './ends-on-its-own'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }
const port = await new Promise<number>(resolve => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const p = (s.address() as AddressInfo).port
    s.close(() => resolve(p))
  })
})
const treg = spawn(process.execPath, ['tests/mock-treg/server.mjs', String(port)], { stdio: 'ignore' })
process.on('exit', () => treg.kill())
const TREG = `http://127.0.0.1:${port}`
for (;;) {
  try { if ((await fetch(`${TREG}/health`)).ok) break } catch { /* not up yet */ }
  await new Promise(r => setTimeout(r, 50))
}
// treg's address is read when the server's modules load.
process.env.TREG_BASE_URL = TREG

const { runMigrations } = await import('../../server/src/db/migrate')
const { providerListOf } = await import('../../server/src/lib/enrich-provider-list')
const { routeFor } = await import('../../server/src/lib/enrich-run-config')
const { normalizeTool } = await import('../../server/src/lib/enrich-tool')
const { enabledProviders, defaultMaxCostPerRow } = await import('../../server/src/lib/enrich-estimate')
const { parseEnrichRunInput } = await import('../../server/src/lib/enrich-run-input')
const { agentRunBody } = await import('../../server/src/lib/enrich-agent-input')
const { recallChoices, rerunInput } = await import('../../server/src/lib/enrich-run-recall')
const { buildEnrichmentConfig } = await import('../../server/src/services/enrich-run-build')
const { estimateEnrichment } = await import('../../server/src/services/enrich-setup')
const { buildEnrichmentStep } = await import('../../server/src/services/waterfall-build-enrich')
const { buildCheck } = await import('../../server/src/services/waterfall-build-check')
const { agentWaterfallBody } = await import('../../server/src/lib/waterfall/agent-args')
const { parseWaterfallInput } = await import('../../server/src/lib/waterfall/input')
const { agentSetup } = await import('../../server/src/services/waterfall-agent-view')
const { readStep } = await import('../../server/src/lib/setups/check-shape')
const { listWithoutPlan } = await import('../../server/src/lib/enrich-provider-list')
const { checkKey, tallyKey } = await import('../../server/src/lib/waterfall/keys')
type Step = import('../../server/src/lib/waterfall/config').WaterfallStep
type Config = import('../../server/src/lib/enrich-run-config').EnrichRunConfig
type Setup = import('../../server/src/services/waterfall-column').WaterfallSetup
type EnrichChoices = import('../../server/src/lib/waterfall/config').EnrichmentChoices
runMigrations()

let failures = 0
async function ok(label: string, fn: () => void | Promise<void>) {
  try {
    await fn(); console.log('ok  ', label)
  } catch (e) { failures++; console.log('FAIL', label, '\n ', (e as Error).stack) }
}
const fixture = (id: string) => normalizeTool(JSON.parse(fs.readFileSync(
  `tests/mock-treg/fixtures/catalog/endpoints/${id}.json`, 'utf8')))!
const find = fixture('treg.people.email.find')
const verify = fixture('treg.people.email.verify')
const FINDERS = [...new Set(find.providers!.map(p => p.provider))]
const CHECKERS = [...new Set(verify.providers!.map(p => p.provider))]
const MINE = ['trykitt', 'quickenrich', 'tomba', 'moltsets']
const sorted = (a: string[]) => [...a].sort()

await ok('the rule: no list is every provider, a list is only its own, skips always out, lowercased', () => {
  assert.deepEqual(providerListOf(find, undefined, ['Hunter']), FINDERS.filter(p => p !== 'hunter'))
  assert.deepEqual(providerListOf(find, null), FINDERS)
  assert.deepEqual(providerListOf(find, ['TryKitt', 'tomba', 'trykitt'], ['TOMBA']), ['trykitt'])
  assert.equal(providerListOf({ ...find, kind: 'single' }, ['trykitt']), null)
})

await ok('no list: the route is what it was before lists (only skips and async ones excluded), and records it', () => {
  const r = routeFor(find, ['hunter'], ['tomba'], false)
  assert.deepEqual(r.exclude, ['tomba', 'wiza'])
  assert.deepEqual(r.prefer, ['hunter'])
  assert.deepEqual(r.only, FINDERS.filter(p => p !== 'tomba'))
})

await ok('a list: everything else in the catalog is excluded, the order kept, a gone name kept but never sent', () => {
  const r = routeFor(find, ['trykitt', 'quickenrich'], [], false, [...MINE, 'goneprovider'])
  assert.deepEqual(r.prefer, ['trykitt', 'quickenrich'])
  assert.deepEqual(r.exclude, sorted(FINDERS.filter(p => !MINE.includes(p))))
  assert.deepEqual(r.only, [...MINE, 'goneprovider'])
  const off = routeFor(find, [], ['tomba'], false, MINE)
  assert.ok(off.exclude.includes('tomba') && !off.only!.includes('tomba'), JSON.stringify(off))
})

await ok('a list prices only its own providers', () => {
  const given = ['domain', 'full_name']
  const on = enabledProviders(find, { providers: MINE, given }).map(p => p.provider)
  assert.ok(on.length > 0 && on.every(p => MINE.includes(p)), JSON.stringify(on))
  assert.ok(defaultMaxCostPerRow(find, { providers: MINE, given }) < defaultMaxCostPerRow(find, { given }))
})

const body = (over: Record<string, unknown> = {}) => ({
  toolId: 'treg.people.email.find', preset: null, columnName: 'Email', continueColumn: false,
  inputs: { full_name: { column: 'Name' }, domain: { column: 'Website' } }, cleanDomains: true,
  providerOrder: [], skipProviders: [], stopAtFirst: false,
  outputs: [{ key: 'email', path: '$.output.email', columnName: 'Email' }],
  rows: { mode: 'all', test: false }, conditions: [], maxCostPerRowUsd: null, spendLimitUsd: null, fresh: false,
  ...over,
})
const build = async (over: Record<string, unknown> = {}) => {
  const input = parseEnrichRunInput(body(over))
  assert.ok('ok' in input, JSON.stringify(input))
  const r = await buildEnrichmentConfig(input.ok, ['Name', 'Website'], 10)
  assert.ok('ok' in r, JSON.stringify(r))
  return r.ok as Config
}

await ok("an agent's provider_order is the list: only those providers are asked, in that order", async () => {
  const args = { tool_id: 'treg.people.email.find', column_name: 'Email',
    inputs: { full_name: 'Name', domain: 'Website' }, outputs: [{ field: 'email', column_name: 'Email' }] }
  const b = agentRunBody({ ...args, provider_order: MINE }, find, null, null) as Record<string, unknown>
  assert.deepEqual(b.providers, MINE, JSON.stringify(b))
  const parsed = parseEnrichRunInput(b)
  assert.ok('ok' in parsed && parsed.ok.providers?.join() === MINE.join(), JSON.stringify(parsed))
  const none = agentRunBody(args, find, null, null) as Record<string, unknown>
  assert.ok(!('error' in none) && none.providers === undefined, JSON.stringify(none))
  const e = (await build({ providerOrder: MINE, providers: MINE })).enrichment
  assert.deepEqual(e.route.prefer, MINE)
  assert.deepEqual(e.route.only, MINE)
  assert.ok(e.route.exclude.includes('hunter') && e.route.exclude.includes('dropleads'), JSON.stringify(e.route))
  assert.ok(e.maxCostPerRowUsd! < (await build()).enrichment.maxCostPerRowUsd!, 'the default cap counts the list')
})

await ok('a rerun asks the same list, and a provider treg added since stays out', async () => {
  const config = await build({ providerOrder: ['trykitt'], providers: MINE })
  const recalled = recallChoices(config, 'Email')
  assert.deepEqual(recalled.providers, MINE)
  const again = rerunInput(recalled, { mode: 'all', status: 'not_enriched', test: null, rowIndexes: null })
  assert.deepEqual(again.providers, MINE)
  const rebuilt = await buildEnrichmentConfig(again, ['Name', 'Website'], 10)
  assert.ok('ok' in rebuilt, JSON.stringify(rebuilt))
  assert.deepEqual(rebuilt.ok.enrichment.route, config.enrichment.route)
  // Saved before "dropleads" was in the catalog: it isn't in the list or the skips, and is still kept out.
  const older = { ...recalled, providers: ['trykitt', 'tomba'], skipProviders: [] }
  const r = await buildEnrichmentConfig(rerunInput(older, again.rows), ['Name', 'Website'], 10)
  assert.ok('ok' in r && r.ok.enrichment.route.exclude.includes('dropleads'), JSON.stringify(r))
})

await ok('a run from before lists asks what it asked, and keeps that list from its next run', async () => {
  const config = await build({ providerOrder: ['hunter'], skipProviders: ['tomba'] })
  const { only: _only, ...route } = config.enrichment.route
  const old: Config = { ...config, enrichment: { ...config.enrichment, route } }
  const recalled = recallChoices(old, 'Email')
  assert.equal(recalled.providers, null)
  const r = await buildEnrichmentConfig(rerunInput(recalled, { mode: 'all', status: 'any', test: null,
    rowIndexes: null }), ['Name', 'Website'], 10)
  assert.ok('ok' in r, JSON.stringify(r))
  assert.deepEqual(r.ok.enrichment.route.exclude, route.exclude)
  assert.deepEqual(r.ok.enrichment.route.prefer, ['hunter'])
  assert.deepEqual(r.ok.enrichment.route.only, FINDERS.filter(p => p !== 'tomba' && p !== 'wiza'))
})

const preset = (over: Record<string, unknown> = {}) => build({ preset: 'verified_email',
  email: { accept: 'safest', guess: false, pattern: 'first.last' },
  outputs: [{ key: 'email', path: '$.output.email', columnName: 'Email' }], ...over })

await ok("a verified email's checks keep their own list; a rerun checks with the same checkers", async () => {
  const plain = (await preset({ skipProviders: ['hunter'] })).enrichment.email!
  assert.deepEqual(plain.verifyExclude, ['hunter'])
  assert.deepEqual(plain.verifyOnly, CHECKERS.filter(p => p !== 'hunter'))
  const picked = await preset({ checkProviders: ['trykitt', 'millionverifier'] })
  const e = picked.enrichment.email!
  assert.deepEqual(e.verifyOnly, ['trykitt', 'millionverifier'])
  assert.deepEqual(e.verifyExclude, sorted(CHECKERS.filter(p => p !== 'trykitt' && p !== 'millionverifier')))
  assert.deepEqual(recallChoices(picked, 'Email').checkProviders, ['trykitt', 'millionverifier'])
  // A finder left out of the finds' list still checks, on the first run and on a rerun.
  const finds = await preset({ providers: MINE })
  assert.ok(finds.enrichment.email!.verifyOnly!.includes('hunter'), JSON.stringify(finds.enrichment.email))
  const back = recallChoices(finds, 'Email')
  assert.deepEqual(back.skipProviders, [])
  const again = await buildEnrichmentConfig(rerunInput(back, { mode: 'all', status: 'any', test: null,
    rowIndexes: null }), ['Name', 'Website'], 10)
  assert.ok('ok' in again, JSON.stringify(again))
  assert.deepEqual(again.ok.enrichment.email!.verifyOnly, finds.enrichment.email!.verifyOnly)
  assert.deepEqual(again.ok.enrichment.route.only, MINE)
})

await ok('the estimate prices the list, and the checks\' list', async () => {
  const est = (providers: string[] | null, checkProviders: string[] | null) => estimateEnrichment('u-list', {
    toolId: 'treg.people.email.find', rows: 10, preset: 'verified_email', given: ['full_name', 'domain'], skip: [],
    order: [], stopAtFirst: false, maxCostPerRowUsd: null, limit: null, list: null, fixed: {}, providers,
    checkProviders })
  const all = await est(null, null), mine = await est(MINE, ['trykitt'])
  assert.ok('ok' in all && 'ok' in mine, JSON.stringify([all, mine]))
  assert.ok(mine.ok.providersOn!.every(p => MINE.includes(p)), JSON.stringify(mine.ok.providersOn))
  assert.ok(mine.ok.defaultMaxCostPerRowUsd < all.ok.defaultMaxCostPerRowUsd)
})

const step = (over: Partial<EnrichChoices> = {}): EnrichChoices => ({
  kind: 'enrichment', toolId: 'treg.people.email.find', inputs: { full_name: 'full_name', domain: 'domain' },
  providerOrder: [], skipProviders: [], stopAtFirst: false, valuePath: null, maxCostUsd: null, ...over,
})
const keys = ['full_name', 'domain']

await ok('a waterfall step: no list asks as before and saves the list it read; a list excludes the rest', async () => {
  const plain = await buildEnrichmentStep('Step 1', step({ skipProviders: ['tomba'] }), 'email', keys, new Set(keys))
  assert.ok('ok' in plain, JSON.stringify(plain))
  assert.deepEqual(plain.ok.built.route.exclude, ['tomba', 'wiza'])
  assert.deepEqual(plain.ok.choices.providers, FINDERS.filter(p => p !== 'tomba'))
  const mine = await buildEnrichmentStep('Step 1', step({ providers: MINE }), 'email', keys, new Set(keys))
  assert.ok('ok' in mine, JSON.stringify(mine))
  assert.deepEqual(mine.ok.built.route.exclude, sorted(FINDERS.filter(p => !MINE.includes(p))))
  assert.deepEqual(mine.ok.choices.providers, MINE)
  const check = await buildCheck('Step 1', { kind: 'verify', accept: 'safest', providers: ['trykitt'] }, 'email',
    keys)
  assert.ok('ok' in check && check.ok, JSON.stringify(check))
  assert.deepEqual(check.ok.choices, { kind: 'verify', accept: 'safest', providers: ['trykitt'] })
})

await ok('a held list name is checked like the order; a saved one is noted, not refused; no plan: refused', async () => {
  const bad = await buildEnrichmentStep('Step 1', step({ providers: ['trykitt', 'nosuchfinder'] }), 'email', keys,
    new Set(keys))
  assert.ok('fail' in bad && bad.message.includes('"nosuchfinder"') && bad.message.includes('providers'),
    JSON.stringify(bad))
  const saved = await buildEnrichmentStep('Step 1', step({ providers: ['trykitt', 'oldfinder'] }), 'email', keys,
    new Set(keys), { list: ['oldfinder'] })
  assert.ok('ok' in saved && saved.ok.ignored.some(n => n.includes('"oldfinder"')), JSON.stringify(saved))
  assert.ok(listWithoutPlan({ kind: 'waterfall', providers: null }, ['trykitt']))
  assert.ok(!listWithoutPlan({ kind: 'waterfall', providers: null }, null))
  assert.ok(!listWithoutPlan(find, ['trykitt']))
})

await ok("a check's keys don't change when its run saves its list (a check from before lists keeps them)", () => {
  const old = { id: 's1', label: 'Find', on: true, requires: [], choices: { kind: 'formula', formula: '"a"' },
    built: { kind: 'formula' },
    check: { choices: { kind: 'verify', accept: 'safest', skipProviders: ['hunter'] },
      built: { kind: 'verify', tool: { id: 'treg.people.email.verify' } } } } as unknown as Step
  const listed = { ...old, check: { ...old.check!, choices: { ...old.check!.choices, providers: CHECKERS } } } as Step
  const w = { resultType: 'email' as const, phone: null }
  assert.equal(tallyKey(w, listed), tallyKey(w, old))
  assert.equal(checkKey(listed, 'a@b.co', {}), checkKey(old, 'a@b.co', {}))
})

await ok("waterfall_column: provider_order is the step's and the check's list; describe hands the list back", () => {
  const target = { rowIndexes: null, generation: null }
  const r = agentWaterfallBody({ sheet_id: 's', column_name: 'Email', result_type: 'email',
    inputs: { full_name: 'Name', domain: 'Website' }, steps: [{ kind: 'enrichment', tool_id: 'treg.people.email.find',
      provider_order: ['tomba', 'trykitt'], check: { kind: 'verify', provider_order: ['trykitt'] } }] },
  null, null, target)
  assert.ok('ok' in r, JSON.stringify(r))
  const parsed = parseWaterfallInput(JSON.parse(JSON.stringify(r.ok)))
  assert.ok('ok' in parsed, JSON.stringify(parsed))
  const s = parsed.ok.steps[0]
  assert.deepEqual((s.choices as EnrichChoices).providers, ['tomba', 'trykitt'])
  assert.deepEqual(s.check, { kind: 'verify', accept: 'safest', providerOrder: ['trykitt'], providers: ['trykitt'] })
  const setup = {
    input: { columnName: 'Email', resultType: 'email', inputs: [], hideStepColumns: true, runIf: null, fresh: false,
      steps: [{ id: 'sabc123', label: 'Find', on: true, requires: null, check: null,
        choices: step({ providerOrder: ['tomba'], providers: ['trykitt', 'tomba', 'moltsets'] }) }] },
    columns: { answeredBy: null, steps: {} }, activeRunId: null, autoRun: false,
  } as unknown as Setup
  const shown = (agentSetup(setup, { secrets: false }).steps as Array<Record<string, unknown>>)[0]
  assert.deepEqual([shown.provider_order, shown.providers], [['tomba'], ['trykitt', 'tomba', 'moltsets']])
})

await ok('describe, sent back as it is, holds the same lists (a step from before lists stays without one)', () => {
  const steps = [
    step({ providerOrder: ['tomba'] }),                                 // before lists: tomba first, then everyone
    step({ providerOrder: [], providers: ['trykitt', 'tomba'] }),       // a list in treg's order
    step({ providerOrder: ['tomba'], skipProviders: ['hunter'], providers: ['tomba', 'moltsets'] }),
  ]
  const check = { kind: 'verify', accept: 'safest', providerOrder: ['trykitt'] }
  const setup = {
    input: { columnName: 'Email', resultType: 'email', inputs: [], hideStepColumns: true, runIf: null, fresh: false,
      steps: steps.map((c, i) => ({ id: `s${i}abcde`, label: `S${i}`, on: true, requires: null, choices: c,
        check: i === 0 ? check : null })) },
    columns: { answeredBy: null, steps: {} }, activeRunId: null, autoRun: false,
  } as unknown as Setup
  const described = agentSetup(setup, { secrets: false })
  const back = agentWaterfallBody({ sheet_id: 's', column_name: 'Email', result_type: 'email',
    inputs: { full_name: 'Name', domain: 'Website' }, steps: described.steps }, null, null,
  { rowIndexes: null, generation: null })
  assert.ok('ok' in back, JSON.stringify(back))
  const parsed = parseWaterfallInput(JSON.parse(JSON.stringify(back.ok)))
  assert.ok('ok' in parsed, JSON.stringify(parsed))
  parsed.ok.steps.forEach((s, i) => {
    const c = s.choices as EnrichChoices
    assert.deepEqual([c.providerOrder, c.skipProviders, c.providers],
      [steps[i].providerOrder, steps[i].skipProviders, steps[i].providers], `step ${i}`)
  })
  assert.deepEqual(parsed.ok.steps[0].check, check)
})

await ok('a setup step keeps the list; one saved before lists reads as every provider', async () => {
  const config = await build({ providerOrder: ['trykitt'], providers: MINE })
  const { columnName: _c, list: _l, ...choices } = recallChoices(config, 'Email')
  const saved = JSON.parse(JSON.stringify({ kind: 'enrichment', name: 'Email', autoRun: null, ...choices }))
  const kept = readStep(saved)
  assert.ok('ok' in kept && kept.ok.kind === 'enrichment', JSON.stringify(kept))
  assert.deepEqual((kept.ok as { providers: string[] | null }).providers, MINE)
  const { providers: _p, checkProviders: _cp, ...older } = saved
  const old = readStep(older)
  assert.ok('ok' in old && (old.ok as { providers: unknown }).providers === null, JSON.stringify(old))
})

treg.kill()
if (failures) { console.error(`${failures} provider list check(s) failed`); process.exit(1) }
console.log('All provider list assertions passed.')
passed()
