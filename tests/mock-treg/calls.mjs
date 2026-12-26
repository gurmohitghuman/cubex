// /call/<tool>, /calls/<id>/result and /calls/<id> (a job's call record), as treg answers them (shapes from the
// live captures in fixtures/calls). Waterfalls run through waterfall.mjs,
// single tools answer their catalog example. Each answer with a call id is
// kept under its Idempotency-Key: the same key and request replays it for
// free (cost 0, the original cost echoed), another request under that key is
// a 422. Every charge lands in the billing log, so specs can check that each
// key was billed once. Steering (all in /__mock/state):
//   scenario {kind, count}: the next `count` calls answer `kind`: 401,
//     insufficient (402 balance), saturated (503), in_progress (409),
//     daily_cap (429), unreachable (500, no call id), firewall (403, no call id)
//   delayMs: every call waits this long first; balanceMicro: what's left;
//   hold: every call, one already waiting too, answers only once it is false again (or a reset);
//   badDomains: requests mentioning one answer 400 catalog_parameter_invalid.
import crypto from 'node:crypto'
import { fixture, hasFixture, state, billing } from './state.mjs'
import { refuseKey } from './account.mjs'
import { isWaterfall, runWaterfall } from './waterfall.mjs'
import { aiSearchAnswer, isAiSearch } from './ai-search.mjs'
import { isJobCount, isJobSearch, jobCountAnswer, jobSearchAnswer } from './jobs.mjs'
import { employeesAnswer, isEmployeeSearch } from './people-titles.mjs'
import {
  asyncCallResult, isAsyncResults, isAsyncStart, isAsyncStatus, jobResults, jobStatus, noteStart, resetAsyncJobs,
  startJob,
} from './async-jobs.mjs'
import {
  isTaskStart, isTaskStatus, noteTask, resetAsyncTasks, startTask, taskCallResult, taskStatus,
} from './async-tasks.mjs'
import { isLocalTool, localAnswer } from './local.mjs'
import { isMapsFree, mapsFreeAnswer } from './maps-free.mjs'

const callId = () => crypto.randomBytes(16).toString('hex')
const keys = new Map()        // Idempotency-Key → { fingerprint, answer }
const inFlight = new Set()
const stored = new Map()      // call id → kept single-tool answer
export function resetCalls() { keys.clear(); inFlight.clear(); stored.clear(); resetAsyncJobs(); resetAsyncTasks() }

const refusal = (status, detail, extra = {}) => ({ status, headers: { 'X-Treg-Call-Id': callId(), 'X-Treg-Error': '1', ...extra }, body: { detail } })

function scenarioAnswer() {
  const s = state.scenario
  if (!s || !(s.count > 0)) return null
  s.count -= 1
  switch (s.kind) {
    case '401': return refusal(401, 'invalid token')
    case 'insufficient': return refusal(402, { error: 'insufficient_balance', message: 'balance too low', balance_micro: state.balanceMicro, estimated_cost_micro: 5000, topup_url: '/app#billing', autotopup_enabled: false })
    case 'saturated': return { status: 503, headers: { 'Retry-After': '1' }, body: { treg_saturated: true, detail: 'treg is busy' } }
    case 'in_progress': return refusal(409, 'a request with this Idempotency-Key is still in progress')
    case 'daily_cap': return refusal(429, { error: 'daily_cap_reached', message: "this team's daily cap is reached" })
    case 'unreachable': return { status: 500, headers: {}, body: { detail: 'upstream connect error' } }
    case 'firewall': return { status: 403, headers: {}, body: 'Forbidden' }
    // The team's own rules: one provider pinned for the job, and treg's own account for a provider out.
    case 'pinned': return refusal(403, { error: 'capability_pinned', message: 'pinned', pinned_provider: 'hunter' })
    case 'capacity': return refusal(503, { error: 'provider_capacity_unavailable', message: 'out', provider: 'apollo' })
    default: return null
  }
}

function singleTool(toolId, req, body) {
  const d = hasFixture(`catalog/endpoints/${toolId}.json`) ? fixture(`catalog/endpoints/${toolId}.json`) : null
  if (!d) return { status: 404, refusal: `no tool '${toolId}' in this org` }
  const provider = d.endpoint.provider ?? toolId.split('.')[0]
  // A tool that answers later (async-jobs.mjs, async-tasks.mjs): its own status codes and costs.
  const later = isAsyncStart(toolId) ? startJob(body) : isAsyncStatus(toolId) ? jobStatus(req.query)
    : isAsyncResults(toolId) ? jobResults(req.query) : isTaskStart(toolId) ? startTask(body, req.headers)
      : isTaskStatus(toolId) ? taskStatus(req.query) : null
  if (later?.refusal) return { status: later.status, refusal: later.refusal }
  // The start sends the tool's async descriptor (the catalog's async block) in X-Treg-Async, replays too.
  if (later) return { ...later, servedBy: toolId, single: true, ...(later.job ? { async: d.endpoint.async } : {}) }
  const own = state.ownKeys.includes(provider)
  const nobody = (req.query + req.body).toLowerCase().includes('nobody')
  const answered = isAiSearch(toolId) ? aiSearchAnswer(toolId, body)
    : isJobCount(toolId) ? jobCountAnswer(toolId, body)
    : isJobSearch(toolId) ? jobSearchAnswer(body)
    : isEmployeeSearch(toolId) ? employeesAnswer(body)
    : isLocalTool(toolId) ? localAnswer(toolId, body, req.query)
    : isMapsFree(toolId) ? mapsFreeAnswer(toolId, body, req.query) : recentPosts(d.example_response ?? { ok: true })
  if (answered.refusal) return { status: 422, refusal: answered.refusal.detail }
  // The provider's own error, relayed as it answered (no X-Treg-Error): a lookup's 404 miss, free.
  if (answered.providerStatus) {
    return { status: 200, relayStatus: answered.providerStatus, body: answered.body, costMicro: 0, servedBy: toolId,
      single: true }
  }
  // A job search is priced per role it answers (an empty page is free), the employee search per person.
  const per = isJobSearch(toolId) ? (nobody ? 0 : answered.jobs.length) : isEmployeeSearch(toolId) ? answered.length : 1
  return {
    status: 200, body: nobody && !isEmployeeSearch(toolId) ? {} : answered,
    costMicro: own ? null : Math.round((d.endpoint.cost?.usd ?? 0) * 1e6) * per, servedBy: toolId, single: true,
  }
}

// A social example's post times (createdUtc, Unix seconds) are fixed days. Served as they are, they age out of a
// search's "posted within N days" (TikTok's oldest post left the 30-day window on 2026-12-12 and broke
// social-research.spec). So they're moved by whole days, gaps and times of day kept, the newest 3 days back from
// today (UTC).
function recentPosts(answer) {
  const times = []
  JSON.stringify(answer, (k, v) => { if (k === 'createdUtc' && typeof v === 'number') times.push(v); return v })
  if (!times.length) return answer
  const day = 86_400
  const shift = (Math.floor(Date.now() / 1000 / day) - 3 - Math.floor(Math.max(...times) / day)) * day
  return JSON.parse(JSON.stringify(answer, (k, v) => (k === 'createdUtc' && typeof v === 'number' ? v + shift : v)))
}

function answer(toolId, req) {
  let body = {}
  if (req.body) {
    const text = req.headers['x-treg-body-encoding'] === 'base64' ? Buffer.from(req.body, 'base64').toString('utf8') : req.body
    try { body = JSON.parse(text) } catch { return refusal(400, 'body is not JSON') }
  }
  const raw = JSON.stringify(body).toLowerCase() + req.query.toLowerCase()
  const bad = (state.badDomains ?? []).find(d => raw.includes(String(d).toLowerCase()))
  if (bad) return refusal(400, { error: 'catalog_parameter_invalid', message: `${bad} is not a valid domain` })
  const run = isWaterfall(toolId) ? runWaterfall(toolId, body, req.headers) : singleTool(toolId, req, body)
  if (run.refusal) return refusal(run.status, run.refusal)
  const cost = run.costMicro
  if (cost !== null && cost > state.balanceMicro) {
    return refusal(402, { error: 'insufficient_balance', message: `${toolId} would cost more than this team's balance`, balance_micro: state.balanceMicro, estimated_cost_micro: cost, topup_url: '/app#billing', autotopup_enabled: false })
  }
  if (cost) state.balanceMicro -= cost
  const id = callId()
  const headers = { 'X-Treg-Call-Id': id }
  if (cost !== null) headers['X-Treg-Cost-Micro'] = String(cost)
  if (run.servedBy) headers['X-Treg-Served-By'] = run.servedBy
  if (run.async) headers['X-Treg-Async'] = JSON.stringify(run.async)
  if (!run.single) {
    headers['X-Treg-Route-Outcome'] = run.outcome
    headers['X-Treg-Providers-Tried'] = run.tried.join(',')
    if (run.capped) headers['X-Treg-Route-Capped'] = 'true'
  } else if (cost) stored.set(id, run.body)
  if (run.job) (isTaskStart(toolId) ? noteTask : noteStart)(run.job, id, req.headers['idempotency-key'] ?? null)
  return { status: run.relayStatus ?? run.status ?? 200, headers, body: run.body, cost: cost ?? 0 }
}

export async function callRoute(req, url, rawBody) {
  // A job's call record: its hold and settled charge (async-jobs.mjs); a call it doesn't know is a 404.
  const record = /^\/calls\/([^/]+)$/.exec(url.pathname)
  if (record && req.method === 'GET') {
    const id = decodeURIComponent(record[1])
    const later = asyncCallResult(id) ?? taskCallResult(id)
    return later ? { status: 200, headers: {}, body: later } : refusal(404, 'call not found')
  }
  const result = /^\/calls\/([^/]+)\/result$/.exec(url.pathname)
  if (result && req.method === 'GET') {
    const id = decodeURIComponent(result[1])
    const kept = stored.get(id)
    return { status: 200, headers: {}, body: { call_ref: id, stored: !!kept, status_code: kept ? 200 : null, response: kept ?? null } }
  }
  if (!url.pathname.startsWith('/call/')) return null
  const refused = refuseKey(req)
  if (refused) return { ...refused, headers: { 'X-Treg-Call-Id': callId(), 'X-Treg-Error': '1' } }
  const toolId = decodeURIComponent(url.pathname.slice('/call/'.length))
  const key = req.headers['idempotency-key']
  const fingerprint = `${req.method}|${url.pathname}|${url.search}|${rawBody}`
  if (key && inFlight.has(key)) return refusal(409, 'a request with this Idempotency-Key is still in progress')
  if (key && keys.has(key)) {
    const kept = keys.get(key)
    if (kept.fingerprint !== fingerprint) return refusal(422, `Idempotency-Key '${key}' was already used for a different request.`)
    const headers = { ...kept.answer.headers }
    if (headers['X-Treg-Cost-Micro'] !== undefined) {
      headers['X-Treg-Original-Cost-Micro'] = headers['X-Treg-Cost-Micro']
      headers['X-Treg-Cost-Micro'] = '0'
    }
    headers['X-Treg-Idempotent-Replay'] = 'true'
    return { status: kept.answer.status, headers, body: kept.answer.body }
  }
  if (key) inFlight.add(key)
  // Calls still being answered (GET /__mock/state inFlightCount): a spec that
  // stops a run waits for 0, so a late charge can't land in the next spec's log.
  state.inFlightCount = (state.inFlightCount ?? 0) + 1
  try {
    if (state.delayMs > 0) await new Promise(resolve => setTimeout(resolve, state.delayMs))
    while (state.hold) await new Promise(resolve => setTimeout(resolve, 25))
    const out = scenarioAnswer() ?? answer(toolId, { method: req.method, headers: req.headers, query: url.search, body: rawBody })
    if (out.cost) billing.push({ key: key ?? null, toolId, costMicro: out.cost })
    // A 409 means "still running": nothing is kept for it.
    if (key && out.headers?.['X-Treg-Call-Id'] && out.status !== 409) keys.set(key, { fingerprint, answer: out })
    return out
  } finally {
    if (key) inFlight.delete(key)
    state.inFlightCount -= 1
  }
}
