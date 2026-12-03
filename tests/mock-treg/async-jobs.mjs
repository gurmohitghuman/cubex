// Tools that answer later (async), as mapsdata.web.scrape.job.* behave through treg (a paid check of 2026-12-02):
// the start answers 202 with a queued job, holds total_limit leads at $0.0019 (X-Treg-Cost-Micro is the hold) and
// sends the tool's async descriptor in X-Treg-Async; a replay of its key answers the same job at 0 with
// X-Treg-Original-Cost-Micro; the free status tool moves the job from queued to running to its end; the free
// results tool answers a signed link to a CSV file (scope emails: the leads with an email). When the job ends treg
// settles the hold by what it delivered (leads with an email) or releases it (a failed job), and
// GET /calls/<start call id> (the call record) says so in async_task. Steering (/__mock/state):
//   asyncPolls: status checks before the job ends (default 1: the first check says running, the next ends it);
//   asyncOutcome: completed (default), failed or cancelled (billed: settles what it delivered);
//   asyncEmails: leads with an email the job finds (default 5; it delivers at most total_limit of them);
//   asyncFileBase: where the file link points (a spec's receiver), default http://files.example.com;
//   asyncFilePath: the link's path, default /maps/<job id>.csv (a spec's receiver answers one fixed path); {city}
//     in it is the job's first city, lowercased (a search of every business in a city: one file a city);
//   asyncSettlePending: how many /calls/<id> reads answer "pending" before the settled charge.
// The file itself is served by the spec (tests/e2e/helpers-receiver.ts); leads-csv.mjs writes one, with the columns
// the real file has and made-up businesses.
import crypto from 'node:crypto'
import { state, billing } from './state.mjs'

const UNIT_MICRO = 1900
const jobs = new Map()        // job id → { id, totalLimit, polls, status, startCall, key, holdMicro, settledMicro }
const byCall = new Map()      // start call id → job id
export function resetAsyncJobs() { jobs.clear(); byCall.clear() }

export const isAsyncStart = (toolId) => toolId === 'mapsdata.web.scrape.job.start'
export const isAsyncStatus = (toolId) => toolId === 'mapsdata.web.scrape.job.status'
export const isAsyncResults = (toolId) => toolId === 'mapsdata.web.scrape.job.results'

const delivered = (job) => Math.min(job.totalLimit, Math.max(0, state.asyncEmails ?? 5))

function view(job) {
  const done = job.status === 'completed' || job.status === 'cancelled'
  const emails = done ? delivered(job) : 0
  return {
    id: job.id, status: job.status, progress: done ? 100 : job.status === 'running' ? 50 : 0, query: job.query,
    total_limit: job.totalLimit, limit_basis: 'emails', lead_count: done ? emails * 40 + 8 : 0, email_count: emails,
    stop_reason: done ? 'limit_reached' : null, error_message: job.status === 'failed' ? 'scrape failed' : null,
    download_urls: done
      ? { csv: `https://files.example.com/x/${job.id}.csv?X-Amz-Expires=86400&X-Amz-Signature=s` } : null,
    warnings: [],
  }
}

// The start: a new job, its hold charged now. Returns the call's answer parts for calls.mjs.
export function startJob(body) {
  const totalLimit = Number(body.total_limit)
  if (!Number.isInteger(totalLimit) || totalLimit < 1 || totalLimit > 100000) {
    return { status: 422, refusal: { error: 'catalog_parameter_invalid', message: 'total_limit must be 1 to 100000' } }
  }
  const id = crypto.randomUUID()
  const job = { id, totalLimit, query: String(body.query ?? ''), city: cityOf(body.cities), polls: 0, status: 'queued',
    holdMicro: totalLimit * UNIT_MICRO,
    settledMicro: null, startCall: null, key: null }
  jobs.set(id, job)
  return { status: 202, body: view(job), costMicro: job.holdMicro, job }
}

// The first city of a search of every business in a city: cities is a list of { city, state } (or its JSON text).
function cityOf(cities) {
  try {
    const list = Array.isArray(cities) ? cities : JSON.parse(String(cities ?? '[]'))
    return String(list[0]?.city ?? '').toLowerCase()
  } catch { return '' }
}

// Called once calls.mjs knows the start's call id and key.
export function noteStart(job, callId, key) { job.startCall = callId; job.key = key; byCall.set(callId, job.id) }

function settle(job) {
  if (job.settledMicro !== null) return
  job.settledMicro = job.status === 'failed' ? 0 : delivered(job) * UNIT_MICRO
  const back = job.holdMicro - job.settledMicro
  state.balanceMicro += back
  if (back) billing.push({ key: job.key, toolId: 'mapsdata.web.scrape.job.start', costMicro: -back, settle: true })
}

export function jobStatus(query) {
  const job = jobs.get(new URLSearchParams(query).get('job_id') ?? '')
  if (!job) return { status: 404, refusal: { error: 'not_found', message: 'no such job' } }
  job.polls += 1
  if (job.status === 'queued' || job.status === 'running') {
    job.status = job.polls > (state.asyncPolls ?? 1) ? state.asyncOutcome ?? 'completed' : 'running'
    if (job.status !== 'running') settle(job)
  }
  return { status: 200, body: view(job), costMicro: 0 }
}

export function jobResults(query) {
  const job = jobs.get(new URLSearchParams(query).get('job_id') ?? '')
  if (!job || job.status !== 'completed' && job.status !== 'cancelled') {
    return { status: 409, refusal: { error: 'not_ready', message: 'the job has not finished' } }
  }
  const base = state.asyncFileBase ?? 'http://files.example.com'
  const path = (state.asyncFilePath ?? `/maps/${job.id}.csv`).replace('{city}', encodeURIComponent(job.city))
  const expires = new Date(Date.now() + 15 * 60_000).toISOString()
  return {
    status: 200, costMicro: 0,
    body: { url: `${base}${path}?X-Amz-Expires=900&X-Amz-Signature=redacted`, expires_at: expires, format: 'csv',
      scope: new URLSearchParams(query).get('scope') ?? 'emails', filename: `${job.query || 'leads'}.csv` },
  }
}

// GET /calls/<id> for a start: the call record as treg answers it (the cost fields of a paid check of 2026-12-02;
// the member and key fields are made up: Cubex must never keep them).
export function asyncCallResult(callId) {
  const job = jobs.get(byCall.get(callId) ?? '')
  if (!job) return null
  const pending = job.settledMicro === null || (state.asyncSettlePending ?? 0) > 0
  if (job.settledMicro !== null && state.asyncSettlePending > 0) state.asyncSettlePending -= 1
  const charged = pending ? null : job.settledMicro
  return {
    call: {
      id: callId, call_ref: callId, endpoint_id: 'mapsdata.web.scrape.job.start', status_code: 202,
      cost_estimated_micro: job.holdMicro, cost_observed_micro: null, cost_charged_micro: charged,
      member_email: 'member@example.com', api_key_name: 'mock key', api_key_prefix: 'treg_mock',
    },
    async_task: {
      status: pending ? 'pending' : job.settledMicro === 0 ? 'released' : 'settled', task_id: job.id,
      reserved_micro: job.holdMicro, settled_micro: charged, error: null, fetch_command: null, ttl_note: null,
    },
    ledger: [{ kind: 'reserve', amount_micro: -job.holdMicro },
      ...(pending ? [] : [{ kind: job.settledMicro ? 'settle' : 'release', amount_micro: -job.settledMicro }])],
    charged_micro: charged,
  }
}
