// Unit test: a price settled by the usage the provider reports (cost.settle "usage") is held at treg at its most,
// the fallback (or worst case) in the price's own units at usd's rate per unit, when that is more than its usd
// (lib/enrich-tool-price.ts). cloro's ChatGPT task (5 credits for $0.002, fallback 13: "every add-on, state and 5
// prompts") was refused 402 route_max_cost by treg in a paid check of 2026-12-02, because Cubex sent its usd as the
// route's max. The per-row most, the estimate's high and the hold a per-row max is checked against are now $0.0052;
// the low stays $0.002, and the settled charge refunds the rest. A price whose fallback and worst case are its
// value keeps its usd. A sync tool is held the same way: crawl4ai's batch extract (6.25 credits for $0.00625, worst
// case 92.5) is held at $0.0925, not its price. A hold that isn't a whole micro-dollar is rounded up (a max a micro
// under treg's hold is refused). The entry is the mock treg's fixture (the live catalog's cost block). No DB, no
// network.
import fs from 'node:fs'
import toolMod from '../../server/src/lib/enrich-tool'
import estimateMod from '../../server/src/lib/enrich-estimate'
const { normalizeTool } = toolMod as typeof import('../../server/src/lib/enrich-tool')
const { defaultMaxCostPerRow, estimateRun, knownCallHold } =
  estimateMod as typeof import('../../server/src/lib/enrich-estimate')

let failures = 0
function check(label: string, cond: boolean, got?: unknown) {
  if (cond) console.log('ok  ', label)
  else { failures++; console.log('FAIL', label, got === undefined ? '' : JSON.stringify(got)) }
}
type Json = Record<string, any>
const detail = (id: string): Json =>
  JSON.parse(fs.readFileSync(`tests/mock-treg/fixtures/catalog/endpoints/${id}.json`, 'utf8'))
const task = detail('cloro.ai-search.chatgpt.scrape.task')
// The same entry with another cost block (a sync tool: no async block).
const priced = (cost: Json, async = false) =>
  normalizeTool({ ...task, endpoint: { ...task.endpoint, cost, ...(async ? {} : { async: null }) } })!
const usage = (over: Json = {}) => ({ type: 'per_success', unit: 'call', currency: 'credit', usd: 0.002, value: 5,
  settle: 'usage', usage: { path: 'credits.creditsCharged', unit: 'credit' }, ...over })

// --- cloro's task, as the catalog lists it ----------------------------------------------------------------------
const cloro = normalizeTool(task)!
check('the fixture keeps the live cost block', task.endpoint.cost.fallback.value === 13
  && task.endpoint.cost.value === 5 && task.endpoint.cost.settle === 'usage')
check('held at 13 credits at $0.002 for 5: $0.0052', cloro.price.holdUsd === 0.0052, cloro.price)
check('its price stays $0.002', cloro.price.usd === 0.002)
check('the per-row most is the hold', defaultMaxCostPerRow(cloro) === 0.0052, defaultMaxCostPerRow(cloro))
const est = estimateRun(cloro, 3, defaultMaxCostPerRow(cloro))
check('the estimate: low at the price, high at the hold',
  est.lowUsd === 0.006 && est.highUsd === 0.0156 && est.perRowLowUsd === 0.002 && est.perRowHighUsd === 0.0052, est)
check('a per-row max is checked against the hold, whatever is sent',
  knownCallHold(cloro, undefined, null) === 0.0052 && knownCallHold(cloro, '3', null) === 0.0052)

// --- The class: any price settled by usage, sync or async ------------------------------------------------------
const flat = priced(usage({ fallback: { value: 5 } }))
check('a fallback equal to its value: no hold, the price as before',
  flat.price.holdUsd === undefined && defaultMaxCostPerRow(flat) === 0.002, flat.price)
check('with no hold, nothing is checked against one', knownCallHold(flat, undefined, null) === null)
const sync = priced(usage({ fallback: { value: 13 } }))
check('a sync tool with a bigger fallback is held at it too', sync.price.holdUsd === 0.0052 && !sync.async
  && defaultMaxCostPerRow(sync) === 0.0052, sync.price)
const worst = priced(usage({ fallback: { value: 13 }, worst_case: 20 }))
check('a worst case past the fallback is the most', worst.price.holdUsd === 0.008, worst.price)
const crawl = priced(usage({ value: 6.25, usd: 0.00625, fallback: { value: 6.25 }, worst_case: 92.5 }))
check("crawl4ai's batch extract (sync): held at its worst case, $0.0925", crawl.price.holdUsd === 0.0925
  && defaultMaxCostPerRow(crawl) === 0.0925 && estimateRun(crawl, 2, 0.0925).highUsd === 0.185, crawl.price)
const apollo = priced(usage({ value: 8, usd: 0.208, fallback: { value: 8 }, worst_case: 20 }), true)
check("apollo's phone check: held at its worst case, $0.52", apollo.price.holdUsd === 0.52, apollo.price)
const third = priced(usage({ value: 3, usd: 0.001, fallback: { value: 13 } }))
check('a hold between micro-dollars is rounded up: 13 thirds of $0.001 is $0.004334',
  third.price.holdUsd === 0.004334 && knownCallHold(third, undefined, null) === 0.004334, third.price)
const flatBilled = priced(usage({ settle: undefined, fallback: { value: 13 } }))
check('a price not settled by usage keeps its usd', flatBilled.price.holdUsd === undefined, flatBilled.price)
const noValue = priced(usage({ value: undefined, fallback: { value: 13 } }))
check('no value to convert from: no hold (never a guess)', noValue.price.holdUsd === undefined, noValue.price)
const free = priced(usage({ usd: 0, fallback: { value: 13 } }))
check('a free price: no hold', free.price.holdUsd === undefined && defaultMaxCostPerRow(free) === 0)

if (failures) { console.log(`\n${failures} failed`); process.exit(1) }
console.log('\nall passed')
