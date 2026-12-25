import { test, expect, APIRequestContext } from '@playwright/test'
import { authedApi, seedSheet } from './helpers'
import { bearer, makeToken, waitForTerminal } from './api-v1-run-helpers'
import { byName, seedViaWebhook, setAutorun, waitRow } from './helpers-autorun'
import { rowsOf } from './helpers-enrich'
import { Receiver } from './helpers-receiver'

// What a request with a saved key got, where it isn't a stored answer of the run that asked: a sample test's
// results put on the sheet, a waterfall value that is in no cell, a dry run's, and a kept answer an auto-run
// replays. A token without 'secrets' reads none of it, with the key still saved or deleted since.
const rx = new Receiver()
const HIDDEN = 'only-with-the-key'
const EMAIL = 'ann.private@acme-corp.com'
let api: APIRequestContext, plain: APIRequestContext, secrets: APIRequestContext

test.describe.configure({ mode: 'default' })
test.beforeAll(async () => {
  await rx.start()
  api = await authedApi()
  plain = await bearer(await makeToken(api, ['read', 'write', 'run'], 'traces plain'))
  secrets = await bearer(await makeToken(api, ['read', 'write', 'run', 'secrets'], 'traces secrets'))
  rx.on('/vendor', { status: 200, body: JSON.stringify({ title: 'Ann', api_secret: HIDDEN, email: EMAIL }) })
})
test.afterAll(async () => { await rx.stop(); await plain?.dispose(); await secrets?.dispose(); await api?.dispose() })

async function savedKey(name: string): Promise<() => Promise<void>> {
  const res = await api.post('/api/settings/api-keys', {
    data: { name, key_type: 'api_key', key_value: 'value-for-the-traces-spec' } })
  expect(res.ok(), await res.text()).toBeTruthy()
  const { id } = await res.json()
  return async () => { expect((await api.delete(`/api/settings/api-keys/${id}`)).ok()).toBeTruthy() }
}
const own = (key: string, more: Record<string, unknown> = {}) => ({ column_name: 'Found', result_type: 'email',
  steps: [{ kind: 'http', label: 'Own', url: `${rx.url('/vendor')}?v={{val}}`, value_path: '$.email',
    headers: { 'X-Key': `/${key}` }, ...more }] })
const columns = (as: APIRequestContext, sheetId: string, data: unknown, headers?: Record<string, string>) =>
  as.post(`/api/v1/sheets/${sheetId}/waterfall-columns`, { data, ...(headers ? { headers } : {}) })
const runsOn = async (sheetId: string, filter = '') =>
  (await (await plain.get(`/api/v1/runs?sheet_id=${sheetId}${filter}`)).json()).runs as Array<{ id: string }>
const results = async (as: APIRequestContext, runId: string) =>
  (await (await as.get(`/api/v1/http-runs/${runId}/results`)).json()).results
const cellsOf = async (sheetId: string) => JSON.stringify(await rowsOf(api, sheetId))

test("a sample test's results put on the sheet stay closed once the key is deleted", async () => {
  test.setTimeout(60_000)
  const { sheetId } = await seedSheet(api, 2)
  const drop = await savedKey('traces_sample')
  const started = await secrets.post(`/api/v1/sheets/${sheetId}/test`, { data: { rows: 2 } })
  expect(started.status(), await started.text()).toBe(201)
  const copyId = (await started.json()).test.test_sheet_id
  const res = await secrets.post(`/api/v1/sheets/${copyId}/http-runs`, { data: { master_column_name: 'Vendor',
    config: { requestConfig: { method: 'GET', url: rx.url('/vendor'), headers: { 'X-Key': 'Bearer /traces_sample' } },
      responseMapping: [{ jsonPath: '$.title', columnName: 'Vendor title' }] } } })
  expect(res.status(), await res.text()).toBe(202)
  await waitForTerminal(secrets, `/api/v1/http-runs/${(await res.json()).run_id}`)
  const applied = await secrets.post(`/api/v1/sheets/${sheetId}/test/apply`, { data: { dry_run: false } })
  expect(applied.ok(), await applied.text()).toBeTruthy()
  await drop()
  await expect.poll(async () => cellsOf(sheetId)).toContain('Ann')
  const [kept] = await runsOn(sheetId)
  const read = (as: APIRequestContext) => as.get(`/api/v1/http-runs/${kept.id}/results?answers=true`)
  expect((await read(plain)).status()).toBe(403)
  expect(await (await read(secrets)).text()).toContain(HIDDEN)
  const add = await plain.post(`/api/v1/sheets/${sheetId}/enrichment-fields`,
    { data: { column: 'Vendor', json_path: '$.api_secret', column_name: 'Taken' } })
  expect(add.status(), await add.text()).toBe(403)
  expect(await cellsOf(sheetId)).not.toContain(HIDDEN)
})

test('a dry run writes no cell, so its answer needs the scope: read, and asked for again', async () => {
  test.setTimeout(60_000)
  const { sheetId } = await seedSheet(api, 1)
  const drop = await savedKey('traces_dry')
  const ask = { ...own('traces_dry'), inputs: { val: 'val' }, dry_run: true }
  const idem = { 'Idempotency-Key': 'traces-dry-1' }
  const first = await columns(secrets, sheetId, ask, idem)
  expect(await first.text()).toContain(EMAIL)
  expect(await cellsOf(sheetId)).not.toContain(EMAIL)
  const [{ id }] = await runsOn(sheetId)
  for (const change of [async () => {}, drop]) {
    await change()
    const [row] = await results(plain, id)
    expect(row.trace[0].outcome).toBe('answered')
    expect(JSON.stringify(row)).not.toContain(EMAIL)
    expect(row.trace[0].detail).toMatch(/reading it needs the 'secrets' scope/)
    // The start's refusal while the key is there; once it's gone, the first answer without the value.
    const again = await columns(plain, sheetId, ask, idem)
    const said = await again.text()
    expect(again.status(), said).toBe(change === drop ? 200 : 403)
    expect(said).not.toContain(EMAIL)
    expect(said).toMatch(/needs the 'secrets' scope/)
  }
  expect(JSON.stringify(await results(secrets, id))).toContain(EMAIL)
})

test("a value its check couldn't run on is in no cell, so it needs the scope", async () => {
  test.setTimeout(60_000)
  const { sheetId } = await seedSheet(api, 1)
  await savedKey('traces_check')
  const started = await columns(secrets, sheetId, { ...own('traces_check',
    { check: { kind: 'formula', formula: '{{value}}.foo.bar' } }), inputs: { val: 'val' } })
  expect(started.status(), await started.text()).toBe(202)
  const id = (await started.json()).run_id
  await waitForTerminal(secrets, `/api/v1/http-runs/${id}`)
  expect(await cellsOf(sheetId)).not.toContain(EMAIL)
  const [row] = await results(plain, id)
  expect(row.trace[0].outcome).toBe('error')
  expect(JSON.stringify(row)).not.toContain(EMAIL)
  expect(JSON.stringify(await results(secrets, id))).toContain(EMAIL)
})

test('a rejected value is read from its cell, and not once its column is gone', async () => {
  test.setTimeout(90_000)
  await savedKey('traces_reject')
  const { sheetId, deliver } = await seedViaWebhook(api, [{ Name: 'One', Website: 'one.com' }])
  const started = await columns(secrets, sheetId, { ...own('traces_reject',
    { check: { kind: 'formula', formula: '{{value}}.length < 3' } }), inputs: { val: 'Website' } })
  expect(started.status(), await started.text()).toBe(202)
  const id = (await started.json()).run_id
  await waitForTerminal(secrets, `/api/v1/http-runs/${id}`)
  expect(await cellsOf(sheetId)).toContain(EMAIL)
  expect(JSON.stringify((await results(plain, id)).map((r: any) => r.trace))).toContain(EMAIL)

  const gone = await plain.delete(`/api/v1/sheets/${sheetId}/columns/${encodeURIComponent('Found (Own)')}`)
  expect(gone.ok(), await gone.text()).toBeTruthy()
  await setAutorun(api, sheetId, { column: 'Found', enabled: true, dailyRowCap: 100 })
  await deliver({ Name: 'Two', Website: 'two.com' })
  await waitRow(api, sheetId, byName('Two'), r => /Not found/.test(r.Found ?? ''))
  const newest = (await runsOn(sheetId)).find(r => r.id !== id)!
  const [row] = await results(plain, newest.id)
  expect(row.trace[0].outcome).toBe('rejected')
  expect(JSON.stringify(row)).not.toContain(EMAIL)
  expect(JSON.stringify(await results(secrets, newest.id))).toContain(EMAIL)
})

test('an auto-run that replays what a stopped one got with a key keeps it closed', async () => {
  test.setTimeout(90_000)
  const drop = await savedKey('traces_auto')
  rx.on('/first', { status: 200, body: JSON.stringify({ note: `internal ${HIDDEN}` }) })
  rx.on('/second', { status: 200, body: JSON.stringify({ email: 'x.y@acme-corp.com' }) })
  const { sheetId, deliver } = await seedViaWebhook(api, [{ Name: 'One', Website: 'one.com' }])
  const step = (label: string, at: string, valuePath: string, headers = {}) => ({ label,
    choices: { kind: 'http', method: 'GET', url: rx.url(`${at}?d={{domain}}`), valuePath, headers } })
  const res = await api.post(`/api/waterfall/sheets/${sheetId}/runs`, { data: { columnName: 'Found',
    resultType: 'email', inputs: [{ key: 'domain', label: 'Domain', source: { column: 'Website' } }],
    steps: [step('Keyed', '/first', '$.note', { 'X-Key': '/traces_auto' }), step('Open', '/second', '$.email')] } })
  expect(res.ok(), await res.text()).toBeTruthy()
  await waitForTerminal(secrets, `/api/v1/http-runs/${(await res.json()).runId}`)
  await setAutorun(api, sheetId, { column: 'Found', enabled: true, dailyRowCap: 100 })
  // The new row's keyed step has answered, its second one waits: the run is stopped there and the key deleted.
  const release = rx.holdPath('/second')
  const seen = rx.hitsOn('/second').length
  await deliver({ Name: 'Two', Website: 'two.com' })
  await rx.waitFor('/second', seen + 1)
  const [going] = await runsOn(sheetId, '&filter=active')
  expect((await secrets.post(`/api/v1/http-runs/${going.id}/cancel`)).ok()).toBeTruthy()
  release()
  await drop()
  const asked = rx.hitsOn('/first').length
  const resumed = await api.post(`/api/autorun/sheets/${sheetId}/pause`,
    { data: { paused: false, column: 'Found', waitingRows: 'run' } })
  expect(resumed.ok(), await resumed.text()).toBeTruthy()
  // The row again: its input emptied, then as it was.
  const at = (await rowsOf(api, sheetId)).findIndex(r => r.Name === 'Two')
  for (const value of ['', 'two.com']) {
    await expect.poll(async () => (await api.put(`/api/sheets/${sheetId}/data`,
      { data: { updates: [{ rowIndex: at, columnName: 'Website', value }] } })).status()).toBe(200)
    await expect.poll(async () => (await rowsOf(api, sheetId))[at].Website ?? '').toBe(value)
  }
  await waitRow(api, sheetId, byName('Two'), r => r.Found === 'x.y@acme-corp.com', 30_000)
  expect(rx.hitsOn('/first').length, 'its kept answer was replayed').toBe(asked)
  const [newest] = await runsOn(sheetId)
  expect(newest.id).not.toBe(going.id)
  const [row] = await results(plain, newest.id)
  expect(row.trace.map((t: any) => t.outcome)).toEqual(['not_found', 'answered'])
  expect(JSON.stringify(row)).not.toContain(HIDDEN)
  expect(row.trace[1].value).toBe('x.y@acme-corp.com')
  expect(JSON.stringify(await results(secrets, newest.id))).toContain(HIDDEN)
})
