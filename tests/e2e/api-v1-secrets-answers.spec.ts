import { test, expect, APIRequestContext } from '@playwright/test'
import { authedApi, seedSheet } from './helpers'
import { bearer, makeToken, waitForTerminal } from './api-v1-run-helpers'
import { call, callError, mcpClient } from './helpers-mcp'
import { rowsOf } from './helpers-enrich'
import { Receiver } from './helpers-receiver'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'

// What a request with a saved key got is read only with the 'secrets' scope: a run's stored answers, a column made
// from them, and what a waterfall's HTTP step got back that wasn't an answer. The key renamed or deleted in Settings
// afterwards opens none of it. The app, a token with 'secrets', cells, and runs without a key work as before.
const rx = new Receiver()
const HIDDEN = 'only-with-the-key'
const REFUSED = /needs the 'secrets' scope/
let api: APIRequestContext, plain: APIRequestContext, secrets: APIRequestContext
let mcp: Client

test.describe.configure({ mode: 'serial' })
test.beforeAll(async () => {
  await rx.start()
  api = await authedApi()
  plain = await bearer(await makeToken(api, ['read', 'write', 'run'], 'answers plain'))
  secrets = await bearer(await makeToken(api, ['read', 'write', 'run', 'secrets'], 'answers secrets'))
  mcp = await mcpClient(await makeToken(api, ['read', 'write'], 'answers mcp'))
  rx.on('/vendor', { status: 200, body: JSON.stringify({ title: 'Ann', api_secret: HIDDEN, email: 'not an address' }) })
})
test.afterAll(async () => {
  await rx.stop(); await plain?.dispose(); await secrets?.dispose(); await mcp?.close(); await api?.dispose()
})

async function savedKey(name: string): Promise<string> {
  const res = await api.post('/api/settings/api-keys', {
    data: { name, key_type: 'api_key', key_value: 'value-for-the-answers-spec' } })
  expect(res.ok(), await res.text()).toBeTruthy()
  return (await res.json()).id
}
async function run(sheetId: string, column: string, header: string): Promise<string> {
  const res = await secrets.post(`/api/v1/sheets/${sheetId}/http-runs`, { data: { master_column_name: column, config: {
    requestConfig: { method: 'GET', url: rx.url('/vendor'), headers: { 'X-Key': header } },
    responseMapping: [{ jsonPath: '$.title', columnName: `${column} title` }] } } })
  expect(res.status(), await res.text()).toBe(202)
  const id = (await res.json()).run_id
  await waitForTerminal(secrets, `/api/v1/http-runs/${id}`)
  return id
}
const answers = (as: APIRequestContext, runId: string) => as.get(`/api/v1/http-runs/${runId}/results?answers=true`)
const addColumn = (as: APIRequestContext, sheetId: string, column: string, name: string) =>
  as.post(`/api/v1/sheets/${sheetId}/enrichment-fields`,
    { data: { column, json_path: '$.api_secret', column_name: name } })

test('a renamed, then deleted key leaves its answers closed, over REST and MCP', async () => {
  test.setTimeout(60_000)
  const { sheetId } = await seedSheet(api, 2)
  const keyId = await savedKey('answers_vendor')
  const runId = await run(sheetId, 'Vendor', 'Bearer /answers_vendor')
  expect(rx.hitsOn('/vendor').at(-1)?.headers['x-key']).toBe('Bearer value-for-the-answers-spec')

  const closed = async (when: string) => {
    const read = await answers(plain, runId)
    expect(read.status(), when).toBe(403)
    expect((await read.json()).error, when).toMatch(REFUSED)
    const add = await addColumn(plain, sheetId, 'Vendor', 'Taken')
    expect(add.status(), when).toBe(403)
    expect(await callError(mcp, 'get_run', { action: 'results', run_type: 'http', run_id: runId, include_answers: true,
    }), when).toMatch(REFUSED)
    expect(await callError(mcp, 'stored_answers', { action: 'add_column', sheet_id: sheetId, column: 'Vendor',
      json_path: '$.api_secret', column_name: 'Taken' }), when).toMatch(REFUSED)
    expect(JSON.stringify(await rowsOf(api, sheetId)), when).not.toContain(HIDDEN)
    // The rows' results and the cells the run wrote are read as before.
    const page = await plain.get(`/api/v1/http-runs/${runId}/results`)
    expect(page.status(), when).toBe(200)
    expect(await page.text()).toContain('Ann')
  }
  await closed('with the key')
  const renamed = await api.put(`/api/settings/api-keys/${keyId}`, { data: { name: 'answers_vendor_prod',
    key_type: 'api_key', key_value: 'value-for-the-answers-spec' } })
  expect(renamed.ok(), await renamed.text()).toBeTruthy()
  await closed('renamed')
  expect((await api.delete(`/api/settings/api-keys/${keyId}`)).ok()).toBeTruthy()
  await closed('deleted')

  expect(await (await answers(secrets, runId)).text()).toContain(HIDDEN)
  const added = await api.post(`/api/enrich/sheets/${sheetId}/fields`,
    { data: { column: 'Vendor', jsonPath: '$.api_secret', name: 'From the app', row: 0 } })
  expect(added.ok(), await added.text()).toBeTruthy()
  await expect.poll(async () => JSON.stringify(await rowsOf(api, sheetId))).toContain(HIDDEN)
})

test('a run without a saved key: a plain token reads its answers and makes a column of them', async () => {
  test.setTimeout(60_000)
  const { sheetId } = await seedSheet(api, 2)
  const runId = await run(sheetId, 'Open', 'typed-in')
  const read = await answers(plain, runId)
  expect(read.status()).toBe(200)
  expect(await read.text()).toContain(HIDDEN)
  expect((await addColumn(plain, sheetId, 'Open', 'Kept')).status()).toBe(202)
  await expect.poll(async () => JSON.stringify(await rowsOf(api, sheetId))).toContain(HIDDEN)
})

test("a waterfall's trace keeps back what a step with a saved key got, also once the key is gone", async () => {
  test.setTimeout(60_000)
  const { sheetId } = await seedSheet(api, 1)
  const keyId = await savedKey('answers_finder')
  const started = await secrets.post(`/api/v1/sheets/${sheetId}/waterfall-columns`, { data: {
    column_name: 'Found', result_type: 'email', inputs: { val: 'val' },
    steps: [{ kind: 'http', label: 'Own', url: `${rx.url('/vendor')}?v={{val}}`, value_path: '$.api_secret',
      headers: { 'X-Key': '/answers_finder' } }] } })
  expect(started.status(), await started.text()).toBe(202)
  const runId = (await started.json()).run_id
  await waitForTerminal(secrets, `/api/v1/http-runs/${runId}`)
  expect((await api.delete(`/api/settings/api-keys/${keyId}`)).ok()).toBeTruthy()

  const trace = async (as: APIRequestContext) =>
    (await (await as.get(`/api/v1/http-runs/${runId}/results`)).json()).results[0].trace[0]
  const kept = await trace(plain)
  expect(kept.outcome).toBe('not_found')
  expect(kept.value).toBeUndefined()
  expect(kept.detail).toMatch(/reading it needs the 'secrets' scope/)
  expect((await trace(secrets)).value).toContain(HIDDEN)
  const seen = await call(mcp, 'get_run',
    { action: 'results', run_type: 'waterfall', run_id: runId, status_filter: 'all' })
  expect(JSON.stringify(seen)).not.toContain(HIDDEN)
})
