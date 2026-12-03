import { test, expect } from '@playwright/test'
import { authedApi, makeAccessToken } from './helpers'
import { freshTreg, ledger, mockBilling, rowsOf, seedCsv } from './helpers-enrich'
import { waitAdded } from './helpers-list'
import { mockTreg } from './helpers-treg'
import { call, callError, mcpClient, waitMcpRun } from './helpers-mcp'
import { Receiver } from './helpers-receiver'
import { leadsCsv } from '../mock-treg/leads-csv.mjs'

// A tool that answers later (async) for agents, against the mock's Google Maps lead scrape
// (tests/mock-treg/async-jobs.mjs): find_enrichments shows it and how its jobs are followed; a test on one row
// starts one job (its hold of 6 leads charged), get_run says the row waits for results, and once the job ends
// the settled charge (5 leads with an email) corrects the ledger, and the CSV file, fetched from the provider's
// file host through the outbound guard and without the treg key, waits for fields; picking them adds the rows.
// The input that sets the hold must be a fixed number, never a column. A failed job fails its row and costs nothing.

const FILE = '/maps/leads.csv'
const MAPS = {
  tool_id: 'mapsdata.web.scrape.job.start', column_name: 'Maps',
  inputs: { query: 'Query', total_limit: { value: '6' } },
}
const FIELDS = [
  { path: '$.name', column_name: 'Name' }, { path: '$.email', column_name: 'Email' },
  { path: '$.address', column_name: 'Address' },
]
const status = (client: any, runId: string) =>
  call(client, 'get_run', { action: 'status', run_type: 'enrichment', run_id: runId })

let receiver: Receiver
test.beforeAll(async () => { receiver = new Receiver(); await receiver.start() })
test.afterAll(async () => { await receiver.stop() })

test('MCP: a Google Maps scrape job, followed to its rows and its settled charge', async () => {
  test.setTimeout(120_000)
  const api = await authedApi()
  await freshTreg(api, {
    asyncPolls: 3, asyncEmails: 5, asyncFileBase: receiver.url('', 'files'), asyncFilePath: FILE,
  })
  receiver.on(FILE, { status: 200, headers: { 'Content-Type': 'text/csv' }, body: leadsCsv(5) })
  const { sheetId } = await seedCsv(api, 'Query\nPlumber')
  const client = await mcpClient(await makeAccessToken(api, ['read', 'write', 'run'], 'e2e mcp async'))

  const found = await call(client, 'find_enrichments', { action: 'search', query: 'google maps scrape' })
  expect(found.tools.find((t: any) => t.tool_id === MAPS.tool_id)).toMatchObject({ answers_later: true })
  const tool = await call(client, 'find_enrichments', { action: 'get', tool_id: MAPS.tool_id })
  expect(tool.adds_rows).toBe(true)
  expect(tool.answers_later).toMatchObject({ results: 'file', gives_up_after_hours: 24 })

  const byColumn = await callError(client, 'run_enrichment', {
    sheet_id: sheetId, ...MAPS, inputs: { query: 'Query', total_limit: 'Query' }, test: true, estimate_only: true,
    list: { new_sheet_name: 'Leads' },
  })
  expect(byColumn).toMatch(/total_limit.*must be a fixed number for the run, not a column/)

  const est = await call(client, 'run_enrichment', {
    sheet_id: sheetId, ...MAPS, test: true, estimate_only: true, list: { new_sheet_name: 'Leads' },
  })
  expect(est.rows_to_process).toBe(1)
  expect(est.estimated_cost_usd.high).toBeCloseTo(0.0114, 6)

  const started = await call(client, 'run_enrichment', {
    sheet_id: sheetId, ...MAPS, test: true, list: { new_sheet_name: 'Leads' },
  })
  // While the job runs the row waits, and its run is parked rather than holding a job slot.
  await expect.poll(async () => (await status(client, started.run_id)).enrichment.waiting_for_results,
    { timeout: 20_000 }).toBe(1)
  expect((await rowsOf(api, sheetId))[0].Maps).toBe('⏳ Processing...')
  const done = await waitMcpRun(client, started.run_id, ['completed'], 60_000)
  expect(done.enrichment.waiting_for_results).toBe(0)
  expect(done.cost_usd).toBeCloseTo(0.0095, 6)
  expect(done.enrichment.list.waiting_for_fields).toEqual({ rows: 1, results: 5 })

  // One start, billed once: its hold, then the settled charge's correction.
  const calls = await mockTreg.requests()
  expect(calls.filter(r => r.path === '/call/mapsdata.web.scrape.job.start')).toHaveLength(1)
  expect(calls.filter(r => r.path === '/call/mapsdata.web.scrape.job.status').length).toBeGreaterThanOrEqual(3)
  expect(ledger(started.run_id).map(c => [c.attempt, c.cost_micro])).toEqual([['j1', 11400], ['s1', -1900]])
  expect((await mockBilling()).reduce((s, b) => s + b.costMicro, 0)).toBe(9500)
  // The file came from its host, asked once, with no treg key and no Authorization header.
  const hits = receiver.hitsOn(FILE)
  expect(hits).toHaveLength(1)
  expect(hits[0].headers['x-treg-token']).toBeUndefined()
  expect(hits[0].headers.authorization).toBeUndefined()

  const fields = await call(client, 'get_list_fields', { sheet_id: sheetId, column: 'Maps' })
  expect(fields.waiting_for_fields).toEqual({ rows: 1, results: 5 })
  expect(fields.fields.map((f: any) => f.path)).toEqual(expect.arrayContaining(['$.name', '$.email', '$.phone']))
  const picked = await call(client, 'stored_answers', {
    action: 'add_rows', sheet_id: sheetId, column: 'Maps', fields: FIELDS,
  })
  expect(picked.source_rows_released).toBe(1)
  await waitAdded(sheetId)
  const dest = await rowsOf(api, started.destination_sheet_id)
  expect(dest).toHaveLength(5)
  expect(dest[0]).toMatchObject({
    Name: 'Example Plumbing 1', Email: 'office@plumber1.example', Address: '101 Example St, Austin, TX 78701',
  })
  await expect.poll(async () => (await rowsOf(api, sheetId))[0].Maps).toBe('✅ 5 rows added')
  await api.dispose()
})

test('MCP: a failed job fails its row and costs nothing', async () => {
  test.setTimeout(60_000)
  const api = await authedApi()
  await freshTreg(api, { asyncPolls: 1, asyncOutcome: 'failed' })
  const { sheetId } = await seedCsv(api, 'Query\nPlumber')
  const client = await mcpClient(await makeAccessToken(api, ['read', 'write', 'run'], 'e2e mcp async failed'))
  const started = await call(client, 'run_enrichment', {
    sheet_id: sheetId, ...MAPS, test: true, list: { new_sheet_name: 'Leads' },
  })
  const done = await waitMcpRun(client, started.run_id, ['completed', 'failed'], 40_000)
  expect(done.cost_usd).toBe(0)
  expect((await rowsOf(api, sheetId))[0].Maps).toMatch(/^❌ .*job failed.*treg charges nothing/)
  expect(ledger(started.run_id).map(c => [c.attempt, c.cost_micro])).toEqual([['j1', 11400], ['s1', -11400]])
  expect((await mockBilling()).reduce((s, b) => s + b.costMicro, 0)).toBe(0)
  await api.dispose()
})

// A job whose answer comes inline, shaped like cloro's ChatGPT task (tests/mock-treg/async-tasks.mjs): it fills the
// row as a tool that answers at once does, with no list. treg holds its price's most (13 credits, $0.0052) and
// refuses a route max under it, so the per-row max and the estimate's high are that hold; the low is its price
// ($0.002), and the settled charge (5 credits) brings the run's cost down to it.
const TASK = {
  tool_id: 'cloro.ai-search.chatgpt.scrape.task', column_name: 'Answer',
  inputs: { taskType: { value: 'CHATGPT' }, payload: 'Payload' },
  outputs: [{ field: 'text', column_name: 'Answer text' }, { field: 'model', column_name: 'Model' }],
}

test('MCP: an AI answer task fills its row, held at its most and settled to its price', async () => {
  test.setTimeout(60_000)
  const api = await authedApi()
  await freshTreg(api, { taskPolls: 2 })
  const { sheetId } = await seedCsv(api, 'Payload\n"{""prompt"":""shoes for flat feet"",""country"":""US""}"')
  const client = await mcpClient(await makeAccessToken(api, ['read', 'write', 'run'], 'e2e mcp async task'))

  // Its answer fills the row, so it adds no rows: the search listing says so too, though it has a list.
  const found = await call(client, 'find_enrichments', { action: 'search', query: 'chatgpt scrape task' })
  expect(found.tools.find((t: any) => t.tool_id === TASK.tool_id))
    .toMatchObject({ answers_later: true, adds_rows: false })
  const tool = await call(client, 'find_enrichments', { action: 'get', tool_id: TASK.tool_id })
  expect(tool.adds_rows).toBe(false)
  expect(tool.answers_later).toMatchObject({ results: 'answer' })
  const est = await call(client, 'run_enrichment', { sheet_id: sheetId, ...TASK, test: true, estimate_only: true })
  expect(est.estimated_cost_usd).toEqual({ low: 0.002, high: 0.0052 })
  const under = await callError(client, 'run_enrichment', {
    sheet_id: sheetId, ...TASK, test: true, max_cost_per_row_usd: 0.002,
  })
  expect(under).toMatch(/under what one call holds at treg \(\$0\.0052\)/)

  const started = await call(client, 'run_enrichment', { sheet_id: sheetId, ...TASK, test: true })
  const done = await waitMcpRun(client, started.run_id, ['completed'], 40_000)
  expect(done.cost_usd).toBeCloseTo(0.002, 6)
  const row = (await rowsOf(api, sheetId))[0]
  expect(row['Answer text']).toBe('Example Shoes and Sample Runners are the usual picks for: shoes for flat feet')
  expect(row.Model).toBe('gpt-example')
  expect(await rowsOf(api, sheetId)).toHaveLength(1)

  // One start, asked to hold up to the most, billed once: the hold, then the settled charge's refund.
  const calls = await mockTreg.requests()
  const starts = calls.filter(r => r.path === `/call/${TASK.tool_id}`)
  expect(starts).toHaveLength(1)
  expect(starts[0].headers['x-treg-route-max-cost']).toBe('0.005200')
  expect(calls.filter(r => r.path === '/call/cloro.ai-search.task.status').length).toBeGreaterThanOrEqual(3)
  expect(ledger(started.run_id).map(c => [c.attempt, c.cost_micro])).toEqual([['j1', 5200], ['s1', -3200]])
  expect((await mockBilling()).reduce((s, b) => s + b.costMicro, 0)).toBe(2000)
  await api.dispose()
})
