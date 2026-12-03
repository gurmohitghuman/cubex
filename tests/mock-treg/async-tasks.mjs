// A tool that answers later (async) with its results inline, as cloro.ai-search.chatgpt.scrape.task's catalog entry
// describes it: the start queues a task and holds the price's most (its fallback, 13 credits, at $0.002 for 5:
// 5200 micro; a paid check of 2026-12-02 was refused 402 route_max_cost when X-Treg-Route-Max-Cost was under
// it), the free status tool moves the task from QUEUED to PROCESSING to COMPLETED with the answer under response,
// and treg settles the hold by the credits the task charged (credits.creditsCharged, 5: 2000 micro). The answer
// and its brands are made up. Steering (/__mock/state):
//   taskPolls: status checks before the task ends (default 1); taskOutcome: COMPLETED (default) or FAILED (free).
import crypto from 'node:crypto'
import { state, billing } from './state.mjs'

const START = 'cloro.ai-search.chatgpt.scrape.task'
const CREDIT_MICRO = 400                 // $0.002 for 5 credits
const HOLD_MICRO = 13 * CREDIT_MICRO     // the fallback: every add-on, state and 5 prompts
const CHARGED = 5
const tasks = new Map()                  // task id → { id, polls, status, startCall, key, settledMicro, prompt }
const byCall = new Map()                 // start call id → task id
export function resetAsyncTasks() { tasks.clear(); byCall.clear() }

export const isTaskStart = (toolId) => toolId === START
export const isTaskStatus = (toolId) => toolId === 'cloro.ai-search.task.status'

function view(task) {
  const done = task.status === 'COMPLETED'
  return {
    task: { id: task.id, taskType: 'CHATGPT', status: task.status, priority: 1, createdAt: task.createdAt,
      latencyMs: done ? 54789 : null, idempotencyKey: null },
    credits: { creditsToCharge: CHARGED, creditsCharged: done ? CHARGED : null },
    ...(done ? { response: {
      model: 'gpt-example', text: `Example Shoes and Sample Runners are the usual picks for: ${task.prompt}`,
      sources: [{ position: 1, label: 'Shoes for flat feet', url: 'https://reviews.example.com/flat-feet' }],
      entities: [{ type: 'brand', name: 'Example Shoes' }, { type: 'brand', name: 'Sample Runners' }],
      citationPills: [],
    } } : {}),
  }
}

// The start: treg refuses a route max under the hold before any charge, else a queued task with its hold.
export function startTask(body, headers) {
  const max = headers['x-treg-route-max-cost']
  if (max !== undefined && Math.round(Number(max) * 1e6) < HOLD_MICRO) {
    return { status: 402, refusal: { error: 'route_max_cost', endpoint_id: START,
      max_cost_micro: Math.round(Number(max) * 1e6), cheapest_micro: HOLD_MICRO } }
  }
  const prompt = body?.payload?.prompt
  if (body?.taskType !== 'CHATGPT' || typeof prompt !== 'string' || !prompt) {
    return { status: 422, refusal: { error: 'catalog_parameter_invalid', message: 'taskType and payload.prompt' } }
  }
  const task = { id: crypto.randomUUID(), polls: 0, status: 'QUEUED', prompt, settledMicro: null,
    createdAt: new Date().toISOString(), startCall: null, key: null }
  tasks.set(task.id, task)
  return { status: 202, body: view(task), costMicro: HOLD_MICRO, job: task }
}

export function noteTask(task, callId, key) { task.startCall = callId; task.key = key; byCall.set(callId, task.id) }

export function taskStatus(query) {
  const task = tasks.get(new URLSearchParams(query).get('taskId') ?? '')
  if (!task) return { status: 404, refusal: { error: 'not_found', message: 'no such task' } }
  task.polls += 1
  if (task.status === 'QUEUED' || task.status === 'PROCESSING') {
    task.status = task.polls > (state.taskPolls ?? 1) ? state.taskOutcome ?? 'COMPLETED' : 'PROCESSING'
    if (task.status !== 'PROCESSING') {
      task.settledMicro = task.status === 'COMPLETED' ? CHARGED * CREDIT_MICRO : 0
      state.balanceMicro += HOLD_MICRO - task.settledMicro
      billing.push({ key: task.key, toolId: START, costMicro: task.settledMicro - HOLD_MICRO, settle: true })
    }
  }
  return { status: 200, body: view(task), costMicro: 0 }
}

// GET /calls/<id> for a start: its hold and, once the task ended, the settled charge (no member fields kept).
export function taskCallResult(callId) {
  const task = tasks.get(byCall.get(callId) ?? '')
  if (!task) return null
  const charged = task.settledMicro
  const pending = charged === null
  return {
    call: { id: callId, call_ref: callId, endpoint_id: START, status_code: 202, cost_estimated_micro: HOLD_MICRO,
      cost_charged_micro: charged, member_email: 'member@example.com', api_key_name: 'mock key' },
    async_task: { status: pending ? 'pending' : charged === 0 ? 'released' : 'settled', task_id: task.id,
      reserved_micro: HOLD_MICRO, settled_micro: charged, error: null },
    charged_micro: charged,
  }
}
