import { test, expect, type APIRequestContext } from '@playwright/test'
import Database from 'better-sqlite3'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { authedApi, seedSheet, importCsv, assertTestDb } from './helpers'
import { bearer, makeToken, waitForTerminal } from './api-v1-run-helpers'
import { mcpClient, call } from './helpers-mcp'
import { Receiver } from './helpers-receiver'

// An HTTP API run's rerun and resume take concurrency, over MCP control_run and
// REST: the new run's batch size (a resume writes it into the run, as a whole
// number, every other setting kept), which a later rerun without it repeats. A local receiver (tests/e2e/net-shim.cjs)
// holds every answer, so the requests Cubex really has in flight are counted:
// exactly that many come, and no more for 2 s. Four sheets are checked side by
// side, each on a path of its own, so those 2 s pass once for all of them. Out of
// range, both surfaces refuse in the same words. Refusals in detail:
// unit/http-run-concurrency.test.ts.
const rx = new Receiver()
const ROWS = 8
let api: APIRequestContext
let v1: APIRequestContext
let mcp: Client

test.describe.configure({ mode: 'serial' })
test.beforeAll(async () => {
  await rx.start()
  api = await authedApi()
  const token = await makeToken(api, ['read', 'write', 'run'], 'http rerun concurrency')
  v1 = await bearer(token)
  mcp = await mcpClient(token, 'http-rerun-concurrency')
})
test.afterAll(async () => { await rx.stop(); await mcp?.close(); await v1?.dispose() })

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
// The config the run stores, as text, read from the test database; and its batch size.
function storedConfig(runId: string): string {
  const db = new Database(assertTestDb(process.env.DB_PATH), { readonly: true })
  try {
    return db.prepare('SELECT config FROM http_runs WHERE id = ?').pluck().get(runId) as string
  } finally { db.close() }
}
const storedBatchSize = (runId: string): unknown => JSON.parse(storedConfig(runId)).batchSize
// A resume changes the batch size alone, written as a whole number ("batchSize":4, not 4.0).
function expectOnlyBatchSize(before: string, runId: string, n: number) {
  const after = storedConfig(runId)
  expect(after).toContain(`"batchSize":${n}`)
  expect(after).not.toContain(`"batchSize":${n}.`)
  expect(JSON.parse(after)).toEqual({ ...JSON.parse(before), batchSize: n })
}

const restRerun = async (runId: string, body: Record<string, unknown>) => {
  const res = await v1.post(`/api/v1/http-runs/${runId}/rerun`, { data: body })
  expect(res.status(), await res.text()).toBe(202)
  return (await res.json()).run_id as string
}
const mcpRerun = async (runId: string, args: Record<string, unknown>) =>
  (await call(mcp, 'control_run', { run_type: 'http', run_id: runId, action: 'rerun', ...args })).run_id as string

// A sheet of its own whose HTTP API column has run once, one row at a time, against a path of its own.
async function columnOn(sheetId: string, path: string) {
  rx.on(path, { status: 200, body: '{"ok":"yes"}' })
  const hits = () => rx.hitsOn(path).length
  const start = await v1.post(`/api/v1/sheets/${sheetId}/http-runs`, { data: {
    // POST: Cubex answers a repeated GET from its 5-minute cache, which would send nothing to count.
    url: rx.url(`${path}?n={{Name}}`), method: 'POST', master_column_name: 'Call', batch_size: 1,
    response_mapping: [{ json_path: '$.ok', column_name: 'OK' }],
  } })
  expect(start.status(), await start.text()).toBe(202)
  const first = (await start.json()).run_id as string
  // Asked with a token of its own: four sheets waiting on one would share its 120 requests a minute.
  const own = await bearer(await makeToken(api, ['read'], `http rerun concurrency ${path}`))
  const done = async (runId: string) =>
    expect((await waitForTerminal(own, `/api/v1/http-runs/${runId}`)).status).toBe('completed')
  await done(first)
  expect(storedBatchSize(first)).toBe(1)
  return {
    first,
    // Starts a run with every answer held: exactly `n` requests come, and no other for 2 s. Then it runs to its end.
    async inFlight(n: number, begin: () => Promise<string>): Promise<string> {
      const before = hits()
      const release = rx.holdPath(path)
      let runId = ''
      try {
        runId = await begin()
        await rx.waitFor(path, before + n)
        for (const until = Date.now() + 2000; Date.now() < until; await sleep(100)) expect(hits() - before).toBe(n)
      } finally { release() }
      expect(storedBatchSize(runId)).toBe(n)
      await done(runId)
      return runId
    },
    // A rerun one at a time, paused while its first request is held, then left to settle.
    async pausedRerun(from: string, pause: (runId: string) => Promise<void>): Promise<string> {
      const before = hits()
      const release = rx.holdPath(path)
      let runId = ''
      try {
        runId = await restRerun(from, { concurrency: 1 })
        await rx.waitFor(path, before + 1)
        await pause(runId)
      } finally { release() }
      await rx.settled(path)
      await expect.poll(async () => (await (await own.get(`/api/v1/http-runs/${runId}`)).json()).status).toBe('paused')
      return runId
    },
  }
}

test('HTTP API reruns and resumes run with the concurrency asked, and later reruns keep it', async () => {
  test.setTimeout(150_000)
  const { tableId, sheetId } = await seedSheet(api, 1)
  const csv = `Name\n${Array.from({ length: ROWS }, (_, i) => `r${i + 1}`).join('\n')}\n`
  const sheets = [sheetId]
  for (const name of ['B', 'C', 'D']) {
    const made = await api.post(`/api/tables/${tableId}/sheets`, { data: { name } })
    expect(made.ok(), await made.text()).toBeTruthy()
    sheets.push((await made.json()).sheet.id)
  }
  for (const id of sheets) expect((await importCsv(api, id, csv, { replaceData: true })).ok()).toBeTruthy()

  const lasts = await Promise.all([
    // A rerun over MCP with concurrency; one over REST without it repeats the one before.
    (async () => {
      const col = await columnOn(sheets[0], '/concurrency-a')
      const three = await col.inFlight(3, () => mcpRerun(col.first, { mode: 'all', concurrency: 3 }))
      return col.inFlight(3, () => restRerun(three, {}))
    })(),
    // The other way round.
    (async () => {
      const col = await columnOn(sheets[1], '/concurrency-b')
      const five = await col.inFlight(5, () => restRerun(col.first, { mode: 'all', concurrency: 5 }))
      return col.inFlight(5, () => mcpRerun(five, { mode: 'all' }))
    })(),
    // A resume over REST changes a paused run's concurrency before it goes on.
    (async () => {
      const col = await columnOn(sheets[2], '/concurrency-c')
      const paused = await col.pausedRerun(col.first, async id =>
        expect((await v1.post(`/api/v1/http-runs/${id}/pause`)).status()).toBe(200))
      const before = storedConfig(paused)
      await col.inFlight(4, async () => {
        const res = await v1.post(`/api/v1/http-runs/${paused}/resume`, { data: { concurrency: 4 } })
        expect(res.status(), await res.text()).toBe(200)
        return paused
      })
      expectOnlyBatchSize(before, paused, 4)
      return paused
    })(),
    // And over MCP; a rerun after it keeps what the resume set.
    (async () => {
      const col = await columnOn(sheets[3], '/concurrency-d')
      const paused = await col.pausedRerun(col.first, async id => {
        await call(mcp, 'control_run', { run_type: 'http', run_id: id, action: 'pause' })
      })
      const before = storedConfig(paused)
      await col.inFlight(2, async () => {
        await call(mcp, 'control_run', { run_type: 'http', run_id: paused, action: 'resume', concurrency: 2 })
        return paused
      })
      expectOnlyBatchSize(before, paused, 2)
      return col.inFlight(2, () => restRerun(paused, {}))
    })(),
  ])

  // Out of range: the same words on both surfaces, and no run starts.
  const hits = () => rx.hitsOn('/concurrency-d').length
  const last = lasts[3]
  const runs = hits()
  for (const bad of [0, 101, 2.5]) {
    const refused = await mcp.callTool({ name: 'control_run',
      arguments: { run_type: 'http', run_id: last, action: 'rerun', concurrency: bad } })
    expect(refused.isError).toBe(true)
    expect((refused.content as Array<{ text: string }>)[0].text).toBe('Input validation error: Invalid arguments '
      + 'for tool control_run: concurrency: concurrency must be a whole number from 1 to 100.')
    const res = await v1.post(`/api/v1/http-runs/${last}/rerun`, { data: { concurrency: bad } })
    expect([res.status(), await res.json()])
      .toEqual([400, { error: 'concurrency must be a whole number from 1 to 100.' }])
  }
  await sleep(500)
  expect(hits()).toBe(runs)
})
