// Over 200 lines: one account, its runs and the doors that read them, shared by every case.
// What a run's requests got with a saved API key is read only with the 'secrets' scope (services/run-saved-keys.ts):
// its stored answers (get_run results with include_answers) and a column made from them (stored_answers add_column).
// The run itself keeps that it used one, so renaming or deleting the key afterwards opens nothing. Values the run
// wrote into cells are read as before, and so is every answer of a run that used no key. A waterfall's trace:
// saved-key-waterfalls.test.ts.
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import { v4 as uuid } from 'uuid'
import { undoKit } from './run-undo-kit'

const k = undoKit('saved-key-answers')
const { db, uid, ok, done, idle, sheet, cells } = k
const { Sidequest } = createRequire(path.resolve('server/src/queue.ts'))('sidequest')
Sidequest.build = () => ({ enqueue: async () => ({}) })
const { createSavedKey } = await import('../../server/src/services/saved-keys')
const { startHttpRun } = await import('../../server/src/services/http-run-start')
const { redactedRequestConfig } = await import('../../server/src/lib/http-request')
const { runResultsAnswer } = await import('../../server/src/mcp/tools-run-results')
const { agentAddField } = await import('../../server/src/services/enrich-agent-fields')
const { addAnswerField } = await import('../../server/src/services/answer-field-add')
const { resumeRun } = await import('../../server/src/services/run-lifecycle')

const { rerunHttpColumn } = await import('../../server/src/services/http-run-rerun')
const { startAutorunRun } = await import('../../server/src/services/autorun-start')
const { pickRows } = await import('../../server/src/services/autorun-pick')
const { loadEntry } = await import('../../server/src/services/autorun-entry')

type Json = Record<string, any>
const PRIVATE = { email: 'a@acme.example', api_secret: 'only-with-the-key', plan: { tier: 'gold' } }
const ctx = (...scopes: string[]) => ({ userId: uid, tokenId: 'tok', scopes: new Set(scopes) }) as any
const READ = ctx('read'), SECRETS = ctx('read', 'write', 'run', 'secrets')
const REFUSED = /needs the 'secrets' scope/

let n = 0
const key = (name: string) => {
  const made = createSavedKey(uid, { name, key_type: 'api_key', key_value: `value-${n++}`, description: null } as any)
  assert.ok('ok' in made, JSON.stringify(made))
  return (made as { ok: { id: string } }).ok.id
}
const rename = (id: string, to: string) => db.prepare('UPDATE api_keys SET name = ? WHERE id = ?').run(to, id)
const drop = (id: string) => db.prepare('DELETE FROM api_keys WHERE id = ?').run(id)
const usedOf = (runId: string) => db.prepare('SELECT saved_keys_used FROM http_runs WHERE id = ?').pluck().get(runId)

// A run as the app starts it, each row's request made as the worker makes it, and its answers kept.
async function httpRun(sid: string, header: string, opts: { allowSecrets?: boolean; column?: string } = {}) {
  const requestConfig = { method: 'GET' as const, url: 'https://api.example.com/{{Name}}',
    headers: { 'X-Key': header } }
  const started = await startHttpRun(uid, { sheetId: sid, masterColumnName: opts.column ?? 'Vendor',
    allowSecrets: opts.allowSecrets ?? true, config: { requestConfig, previewSize: 1,
      responseMapping: [{ jsonPath: '$.email', columnName: `${opts.column ?? 'Vendor'} email` }] } })
  assert.ok('ok' in started, JSON.stringify(started))
  const runId = started.ok.runId
  await idle(sid)
  answerRows(sid, runId, requestConfig, opts.allowSecrets ?? true)
  db.prepare("UPDATE http_runs SET status = 'completed', placeholder_work = NULL WHERE id = ?").run(runId)
  return runId
}
function answerRows(sid: string, runId: string, requestConfig: Json, allow: boolean) {
  for (const i of [0, 1]) {
    const asked = redactedRequestConfig(requestConfig as any, { Name: `P${i}` }, uid, allow, runId)
    db.prepare(`INSERT INTO http_results (id, run_id, user_id, row_index, request_config, response_data, status)
      VALUES (?,?,?,?,?,?, 'completed')`).run(uuid(), runId, uid, i, JSON.stringify(asked), JSON.stringify(PRIVATE))
  }
}
const people = () => sheet([{ Name: 'P0' }, { Name: 'P1' }], ['Name'])
const answers = async (c: any, runId: string) => JSON.stringify(
  await runResultsAnswer(c, { run_type: 'http', run_id: runId, include_answers: true, status_filter: 'all' }))
const addField = (sid: string, secrets: boolean, column = 'Vendor', name = 'Taken') =>
  agentAddField(uid, sid, { column, json_path: '$.api_secret', column_name: name }, secrets) as Promise<Json>

await ok('renaming or deleting the key afterwards opens nothing', async () => {
  for (const [what, change] of [['nothing', () => {}], ['rename', (id: string) => rename(id, `gone-${id}`)],
    ['delete', drop]] as Array<[string, (id: string) => void]>) {
    const sid = people(), name = `vendor-${what}`, id = key(name)
    const runId = await httpRun(sid, `Bearer {{${name}}}`)
    change(id)
    const read = await answers(READ, runId)
    assert.ok(!read.includes('only-with-the-key'), `${what}: the answer isn't shown`)
    assert.match(read, REFUSED, what)
    assert.ok((await answers(SECRETS, runId)).includes('only-with-the-key'), `${what}: 'secrets' still reads it`)
  }
})

await ok('a key made only after the run started counts from the moment it is read', async () => {
  const sid = people()
  const id = key('later')
  rename(id, 'not-yet')
  const requestConfig = { method: 'GET', url: 'https://api.example.com/{{Name}}', headers: { 'X-Key': '/later' } }
  const runId = await httpRun(sid, 'none')
  assert.equal(usedOf(runId), 0)
  rename(id, 'later')
  redactedRequestConfig(requestConfig as any, { Name: 'P0' }, uid, true, runId)
  assert.equal(usedOf(runId), 1)
  drop(id)
  assert.match(await answers(READ, runId), REFUSED)
})

await ok('a run whose request names a key is marked as it starts: a start, a rerun, an auto-run', async () => {
  // Before any row reads the key: a waterfall may replay a kept answer without asking for it again.
  const sid = people()
  key('at-start')
  const started = await startHttpRun(uid, { sheetId: sid, masterColumnName: 'Vendor', allowSecrets: true, config: {
    requestConfig: { method: 'GET', url: 'https://api.example.com/{{Name}}', headers: { 'X-Key': '/at-start' } },
    previewSize: 1, responseMapping: [{ jsonPath: '$.email', columnName: 'Vendor email' }] } })
  assert.ok('ok' in started, JSON.stringify(started))
  assert.equal(usedOf(started.ok.runId), 1)
  await idle(sid)
  const over = db.prepare("UPDATE http_runs SET status = 'completed', placeholder_work = NULL WHERE sheet_id = ?")
  over.run(sid)
  const again = await rerunHttpColumn(uid, { sheetId: sid, masterColumnName: 'Vendor' }) as Json
  assert.ok('ok' in again, JSON.stringify(again))
  assert.equal(usedOf(again.ok.runId), 1)
  await idle(sid)
  over.run(sid)
  const config = JSON.parse(
    db.prepare('SELECT config FROM http_runs WHERE id = ?').pluck().get(again.ok.runId) as string)
  const plan = { kind: 'http', statusColumn: 'Vendor', config, columns: ['Name', 'Vendor', 'Vendor email'],
    requestCols: ['Name'], where: [], rule: null } as any
  const entry = uuid()
  db.prepare("UPDATE rows SET data = json_object('Name', 'New') WHERE sheet_id = ?").run(sid)
  db.prepare(`INSERT INTO autorun_columns (id, user_id, sheet_id, status_column, kind, input_columns,
    watermark_row_index) VALUES (?,?,?,'Vendor','http','["Name"]',-1)`).run(entry, uid, sid)
  const e = loadEntry(entry)!
  const auto = await startAutorunRun(e, plan, await pickRows(e, plan, 100),
    { config, allowSecrets: 1, outputs: ['Vendor email'], dest: null }) as Json
  assert.ok('started' in auto, JSON.stringify(auto))
  assert.equal(usedOf(auto.started.runId), 1)
})

await ok('a run that used no key reads as before, also when a key is made or deleted later', async () => {
  const sid = people()
  const runId = await httpRun(sid, 'plain')
  drop(key('unrelated'))
  assert.equal(usedOf(runId), 0)
  assert.ok((await answers(READ, runId)).includes('only-with-the-key'))
  const added = await addField(sid, false)
  assert.ok('ok' in added, JSON.stringify(added))
  await idle(sid)
  assert.deepEqual(cells(sid, 'Taken'), ['only-with-the-key', 'only-with-the-key'])
})

await ok('no column from its answers without the scope, whatever happened to the key; nothing is changed', async () => {
  for (const change of [() => {}, (id: string) => rename(id, `moved-${id}`), drop]) {
    const sid = people(), id = key(`crm-${n}`)
    const name = db.prepare('SELECT name FROM api_keys WHERE id = ?').pluck().get(id)
    const runId = await httpRun(sid, `Bearer /${name}`)
    change(id)
    const before = db.prepare('SELECT column_order, data_version FROM sheets WHERE id = ?').get(sid)
    const config = db.prepare('SELECT config FROM http_runs WHERE id = ?').pluck().get(runId)
    const out = await addField(sid, false)
    assert.equal(out.fail, 'forbidden', JSON.stringify(out))
    assert.match(out.message, REFUSED)
    assert.deepEqual(db.prepare('SELECT column_order, data_version FROM sheets WHERE id = ?').get(sid), before)
    assert.equal(db.prepare('SELECT config FROM http_runs WHERE id = ?').pluck().get(runId), config)
    const allowed = await addField(sid, true)
    assert.ok('ok' in allowed, JSON.stringify(allowed))
    await idle(sid)
    assert.deepEqual(cells(sid, 'Taken'), ['only-with-the-key', 'only-with-the-key'])
  }
})

await ok("an older run of the column that used a key counts too, and so does a newest one that would", async () => {
  const sid = people(), id = key('old-crm')
  const old = await httpRun(sid, 'Bearer /old-crm')
  drop(id)
  // The column was changed since to a request without a key, and ran again.
  const newer = uuid()
  db.prepare(`INSERT INTO http_runs (id, sheet_id, user_id, config, status, master_column_name, saved_keys_used,
      created_at)
    SELECT ?, sheet_id, user_id, replace(config, 'Bearer /old-crm', 'plain'), status, master_column_name, 0,
      datetime('now', '+1 minute') FROM http_runs WHERE id = ?`).run(newer, old)
  assert.equal((await addField(sid, false)).fail, 'forbidden')
  // Never run with it yet: the path would be filled by the next run, which reads the key.
  const other = people(), late = key('late-crm')
  rename(late, 'late-crm-2')
  const runId = await httpRun(other, 'plain')
  db.prepare("UPDATE http_runs SET config = json_set(config, '$.requestConfig.headers.\"X-Key\"', ?) WHERE id = ?")
    .run('Bearer {{late-crm-2}}', runId)
  assert.equal(usedOf(runId), 0)
  const late2 = await addField(other, false)
  assert.equal(late2.fail, 'forbidden')
  assert.match(late2.message, /requests name saved API key\(s\) \(late-crm-2\)/)
})

await ok('the app adds the column as before', async () => {
  const sid = people()
  key('app-key')
  await httpRun(sid, 'Bearer /app-key')
  const out = await addAnswerField(uid, sid,
    { column: 'Vendor', jsonPath: '$.plan.tier', name: 'Tier', row: null }, { hasSecretsScope: true })
  assert.ok('ok' in out, JSON.stringify(out))
  await idle(sid)
  assert.deepEqual(cells(sid, 'Tier'), ['gold', 'gold'])
})

await ok("a paused run resumed without the scope after its key was renamed stays closed", async () => {
  const sid = people(), id = key('half-way')
  const runId = await httpRun(sid, 'Bearer /half-way')
  db.prepare("UPDATE http_runs SET status = 'paused' WHERE id = ?").run(runId)
  rename(id, 'half-way-2')
  const resumed = await resumeRun('http', runId, uid, false)
  assert.ok('ok' in resumed, JSON.stringify(resumed))
  assert.equal(db.prepare('SELECT allow_secrets FROM http_runs WHERE id = ?').pluck().get(runId), 0)
  assert.match(await answers(READ, runId), REFUSED)
})

await ok('a run that used no key stays readable when a key is later named like a column it reads', async () => {
  const sid = people()
  const runId = await httpRun(sid, 'plain')
  const id = key('Name')
  assert.equal(usedOf(runId), 0)
  assert.ok((await answers(READ, runId)).includes('only-with-the-key'))
  drop(id)
})

await ok('a run that reads its first key while its answers are read: asked after them, so none slips out', async () => {
  const sid = people()
  const runId = await httpRun(sid, 'plain')
  assert.equal(usedOf(runId), 0)
  const real = db.prepare.bind(db)
  // The run's first row with a key is marked and stored just as the page's rows were read.
  ;(db as any).prepare = (sql: string) => {
    const st = real(sql) as any
    if (!/FROM http_results res/.test(sql)) return st
    return { all: (...a: unknown[]) => {
      real('UPDATE http_runs SET saved_keys_used = 1 WHERE id = ?').run(runId)
      return st.all(...a)
    } }
  }
  try { assert.match(await answers(READ, runId), REFUSED) } finally { (db as any).prepare = real }
})

done()
