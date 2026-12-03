// Unit test for tools that answer later (async), the pure parts: the catalog's async block read as a spec
// (lib/enrich-async.ts), which tools stay hidden, the price of a hold (lib/enrich-tool-price.ts and the estimate),
// how the status and results tools are described (lib/enrich-async-tool.ts), treg's settled charge
// (services/enrich-async-settle.ts settledOf) and a waterfall's pending answer (lib/enrich-routed-pending.ts).
// The catalog entries are the mock treg's fixtures (treg's public catalog of 2026-12-02, slimmed). No DB, no network.
import fs from 'node:fs'
import asyncMod from '../../server/src/lib/enrich-async'
import toolMod from '../../server/src/lib/enrich-tool'
import asyncToolMod from '../../server/src/lib/enrich-async-tool'
import estimateMod from '../../server/src/lib/enrich-estimate'
import pendingMod from '../../server/src/lib/enrich-routed-pending'
const {
  readAsyncSpec, asyncHiddenReason, jobStateOf, jobIdOf, checkEveryMs, asyncRequest, withoutSignedLinks, readDotted,
} = asyncMod as typeof import('../../server/src/lib/enrich-async')
const { normalizeTool, hiddenReason, summarizeTool } = toolMod as typeof import('../../server/src/lib/enrich-tool')
const { asyncToolOf, asyncOutputs } = asyncToolMod as typeof import('../../server/src/lib/enrich-async-tool')
const { knownCallHold, defaultMaxCostPerRow, reservedRows, dialOf } =
  estimateMod as typeof import('../../server/src/lib/enrich-estimate')
const { routedPending } = pendingMod as typeof import('../../server/src/lib/enrich-routed-pending')

let failures = 0
function check(label: string, cond: boolean) {
  if (cond) console.log('ok  ', label)
  else { failures++; console.log('FAIL', label) }
}
const detail = (id: string) =>
  JSON.parse(fs.readFileSync(`tests/mock-treg/fixtures/catalog/endpoints/${id}.json`, 'utf8'))
const start = detail('mapsdata.web.scrape.job.start')
const status = detail('mapsdata.web.scrape.job.status')
const results = detail('mapsdata.web.scrape.job.results')

// --- The spec -------------------------------------------------------------------------------------------------
const read = readAsyncSpec(start.endpoint.async)
check('the maps start reads as a spec', 'spec' in read)
const spec = 'spec' in read ? read.spec : null!
check('job id from id', spec.idFrom === 'id')
check('polls the status tool by job_id in the path', spec.poll.toolId === 'mapsdata.web.scrape.job.status'
  && spec.poll.param.in === 'pathParams' && spec.poll.param.name === 'job_id')
check('fetches the results tool',
  'fetch' in spec.result && spec.result.fetch.toolId === 'mapsdata.web.scrape.job.results')
check('a day at most', spec.maxAgeS === 86400 && spec.intervalS === 60)
check('a link poll is refused', 'why' in readAsyncSpec({ ...start.endpoint.async, poll: { url_from: 'links.self' } }))
check('no status words is refused', 'why' in readAsyncSpec({ ...start.endpoint.async, status: { path: 'status' } }))
check('no results is refused', 'why' in readAsyncSpec({ ...start.endpoint.async, result: {} }))
check('a status path result is taken', (() => {
  const r = readAsyncSpec({ ...start.endpoint.async, result: { path: 'data.items' } })
  return 'spec' in r && 'path' in r.spec.result && r.spec.result.path === 'data.items'
})())
check('max_age is held at a day', (() => {
  const r = readAsyncSpec({ ...start.endpoint.async, max_age: 7 * 86400 })
  return 'spec' in r && r.spec.maxAgeS === 86400
})())

// --- What shows ---------------------------------------------------------------------------------------------
check('the maps start is not hidden',
  hiddenReason(start.endpoint) === null && asyncHiddenReason(start.endpoint) === null)
check('a bare async flag stays hidden', /answers later/.test(hiddenReason({ async: { poll: 'x' } }) ?? ''))
check('the status tool stays hidden (utility)', hiddenReason(status.endpoint) === 'kind utility')
check('an async media tool stays hidden', hiddenReason({ ...start.endpoint, platform: 'video-gen' }) !== null)
check('an async action stays hidden', hiddenReason({ ...start.endpoint, kind: 'action' }) === 'kind action')
check('summaries mark it answersLater', summarizeTool(start.endpoint)?.answersLater === true)
check('other tools are not marked', summarizeTool(status.endpoint)?.answersLater === undefined)

// --- The price: a hold of total_limit leads -------------------------------------------------------------------
const tool = normalizeTool(start)!
check('priced per lead at $0.0019', tool.price.type === 'per_result' && tool.price.usd === 0.0019
  && tool.price.unit === 'lead')
check('its dial is total_limit, at most 100,000', tool.price.reserve?.input === 'total_limit'
  && tool.price.reserve.max === 100000 && tool.price.reserve.default === null)
check('5 leads hold $0.0095', knownCallHold(tool, '5', null) === 0.0095)
check('a column-fed total_limit is held at its most ($190)', knownCallHold(tool, '{{Leads}}', null) === null
  && reservedRows(tool, '{{Leads}}') === 100000
  && defaultMaxCostPerRow(tool, { limit: reservedRows(tool, '{{Leads}}') }) === 190)
check('the dial reads the template', dialOf(tool, { total_limit: '5', query: 'x' }) === '5')
check('a tool that answers now keeps its own price', (() => {
  const t = normalizeTool({ ...start, endpoint: { ...start.endpoint, async: null } })!
  return t.price.type === 'per_success' && t.price.usd === 190 && !t.price.reserve
})())

// --- Status, results, requests -----------------------------------------------------------------------------
check('queued is progress', jobStateOf(spec, { status: 'queued' }).state === 'progress')
check('Completed (any case) is success', jobStateOf(spec, { status: 'Completed ' }).state === 'success')
check('cancelled is billed', jobStateOf(spec, { status: 'cancelled' }).state === 'billed_failure')
check('failed is failure', jobStateOf(spec, { status: 'failed' }).state === 'failure')
check('an unknown word waits', jobStateOf(spec, { status: 'paused' }).state === 'unknown')
check('no status at all waits', jobStateOf(spec, { nope: 1 }).state === 'unknown')
check('job id read', jobIdOf(spec, start.example_response) === start.example_response.id)
check('a number id is read as text', jobIdOf({ ...spec, idFrom: 'job.n' }, { job: { n: 42 } }) === '42')
check('no id', jobIdOf(spec, {}) === null)
check('checks every 60 s', checkEveryMs(spec) === 60_000)
check('a 1 s interval is held at 15 s', checkEveryMs({ ...spec, intervalS: 1 }) === 15_000)
check('an hour interval is held at 10 min', checkEveryMs({ ...spec, intervalS: 3600 }) === 600_000)
const poll = asyncRequest({ toolId: spec.poll.toolId, method: 'GET' }, spec.poll.param, 'j-1')
check('the poll goes through treg, path param as query', poll.path === '/call/mapsdata.web.scrape.job.status'
  && poll.query === 'job_id=j-1' && poll.body === null)
const bodyPoll = asyncRequest({ toolId: 'a.b.c', method: 'POST' }, { in: 'body', name: 'task' }, 'j-2', { x: '1' })
check('a body param goes in the JSON body', bodyPoll.body === '{"task":"j-2"}' && bodyPoll.query === 'x=1')
check('dotted read with a list position', readDotted({ a: [{ b: 'x' }] }, 'a.0.b') === 'x')

// --- How the job is followed --------------------------------------------------------------------------------
type Made = ReturnType<typeof asyncToolOf>
const toolOf = (m: Made) => { if ('why' in m) throw new Error(m.why); return m.tool }
const t = toolOf(asyncToolOf(spec, status, results))
check('results come as a CSV file, asked as csv', !!t.file && t.fetch?.query.format === 'csv'
  && t.fetch.method === 'GET' && t.pollMethod === 'GET')
check('scope is a results input, at the catalog\'s default', t.fetch?.query.scope === 'emails'
  && t.fetch.options.some(o => o.name === 'scope' && o.values?.includes('all'))
  && !t.fetch.options.some(o => o.name === 'format'))
const io = asyncOutputs(t, status, results)
check('a file tool lists its rows under results', io.list?.path === '$.results' && io.arrays[0] === '$.results')
check('outputs are the status answer\'s fields', io.outputs.some(o => o.path === '$.email_count')
  && !io.outputs.some(o => o.path.includes('[')))
const json = toolOf(asyncToolOf(spec, status, { ...results, example_response: { items: [{ name: 'a' }] } }))
check('a JSON results tool is no file', json.fetch !== null && json.file === null)
check('its outputs come from its answer', asyncOutputs(json, status, { example_response: { items: [{ name: 'a' }] } })
  .list?.path === '$.items')
const zip = asyncToolOf(spec, status, { ...results, endpoint: { method: 'GET', input: {} },
  example_response: { url: 'https://files.example.com/a.zip?sig=x' } })
check('a results link that is not CSV hides the tool', 'why' in zip && /link to a file/.test(zip.why))
const pathSpec = (path: string) => ({ ...spec, result: { path } })
const pollWith = (ex: unknown) => ({ ...status, example_response: ex })
check('a status field holding data runs inline', 'tool' in asyncToolOf(pathSpec('items.0.results'),
  pollWith({ items: [{ results: { email: 'a@b.example' } }] }), null))
check('an API path as the result hides it', 'why' in asyncToolOf(pathSpec('resultsURL'),
  pollWith({ resultsURL: '/public/v1/jobs/1/results' }), null))
check('a signed link with no CSV sign hides it', 'why' in asyncToolOf(pathSpec('results_url'),
  pollWith({ results_url: 'https://api.example.com/bulk/1/results?sig=x' }), null))
check('a file described by name hides it', 'why' in asyncToolOf(pathSpec('files.0'),
  pollWith({ files: [{ name: 'report.xlsx', file: 'f1' }] }), null))
const csvLink = asyncToolOf(pathSpec('download.url'),
  pollWith({ download: { url: 'https://f.example/x.csv?sig=1' } }), null)
check('a CSV link in the status answer is read as a file',
  'tool' in csvLink && csvLink.tool.file?.urlPath === 'download.url')
const { withResultsInputs } = asyncToolMod as typeof import('../../server/src/lib/enrich-async-tool')
const all = withResultsInputs(t, { scope: 'all' })
check('results_inputs set scope=all', 'tool' in all && all.tool.fetch?.query.scope === 'all')
const badPick = withResultsInputs(t, { scope: 'everyone' })
check('a value it doesn\'t list is refused in plain words',
  'why' in badPick && /takes emails, all, filtered/.test(badPick.why))
check('an input it doesn\'t have is refused', 'why' in withResultsInputs(t, { colour: 'red' }))

const buildMod = await import('../../server/src/lib/enrich-async-build')
const { asyncRunOf } = buildMod as typeof import('../../server/src/lib/enrich-async-build')
const later = { ...tool, async: t }
const byColumn = asyncRunOf(later, { query: '{{Query}}', total_limit: '{{Leads}}' }, undefined)
check('a column for the hold input is refused', 'why' in byColumn && /fixed number/.test(byColumn.why))
check('a fixed number is taken', 'async' in asyncRunOf(later, { total_limit: '6' }, { scope: 'all' }))
check('past its most is refused', 'why' in asyncRunOf(later, { total_limit: '100001' }, undefined))
check('results_inputs on a tool that answers now is refused',
  'why' in asyncRunOf({ ...tool, async: null }, {}, { a: 'b' }))

// --- Signed links, settled charges, a waterfall's pending answer ----------------------------------------------
const cut = withoutSignedLinks(status.example_response) as { download_urls: { csv: string } }
check('signed links lose their query', !cut.download_urls.csv.includes('?')
  && cut.download_urls.csv.startsWith('https://files.example.com/'))
check('a plain link stays', withoutSignedLinks('https://acme.example/a?page=2') === 'https://acme.example/a?page=2')
check('a routed 202 pending is pending', routedPending(202, { _treg: { outcome: 'pending' } }))
check('a 200 is not', !routedPending(200, { _treg: { outcome: 'pending' } }) && !routedPending(202, {}))

const settleMod = await import('../../server/src/services/enrich-async-settle')
const { settledOf } = settleMod as typeof import('../../server/src/services/enrich-async-settle')
check('pending: no charge yet', settledOf({ async_task: { status: 'pending', settled_micro: null } }) === null)
check('settled: its amount', settledOf({ async_task: { status: 'settled', settled_micro: 9500 } }) === 9500)
check('released: nothing', settledOf({ async_task: { status: 'released', settled_micro: null } }) === 0)
check('timed out: nothing', settledOf({ async_task: { status: 'timed_out' } }) === 0)
check('no task: not trusted, asked again', settledOf({ call: { cost_charged_micro: 1900 } }) === null)
check('awaiting usage: not yet', settledOf({ async_task: { status: 'awaiting_usage' } }) === null)
check('charged_micro alone: not trusted', settledOf({ charged_micro: 0 }) === null)

if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1) }
console.log('\nall enrich-async checks passed')
