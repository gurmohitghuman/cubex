// A sheet tab's dot (server lib/sheet-tab-activity.ts, client lib/sheet-tab-activity.ts) on a migrated throwaway
// DB: the sheet list gives each sheet its AI and HTTP runs going now (pending or running) and paused, as the home
// counts them (never a setup-only run, a finished one or another sheet's); the tab list key moves when a run starts,
// pauses, resumes or ends and stays put while a run fills rows, so an open table's tabs follow runs without
// re-reading the table every second; the counts read the run tables' partial status indexes, never a whole run
// table; and the dot's state and hover words.
import assert from 'node:assert/strict'
import { v4 as uuid } from 'uuid'
import dbMod from '../../server/src/lib/db'
import migMod from '../../server/src/db/migrate'
import helpersMod from '../../server/src/lib/sheet-crud-helpers'
import keyMod from '../../server/src/lib/sheet-list-key'
import activityMod from '../../server/src/lib/sheet-tab-activity'
import { tabActivity } from '../../client/src/lib/sheet-tab-activity'
const { db } = dbMod as typeof import('../../server/src/lib/db')
const { runMigrations } = migMod as typeof import('../../server/src/db/migrate')
const { listSheets, getSheetForClient } = helpersMod as typeof import('../../server/src/lib/sheet-crud-helpers')
const { sheetListKey } = keyMod as typeof import('../../server/src/lib/sheet-list-key')
const { TAB_ACTIVITY_COLUMNS } = activityMod as typeof import('../../server/src/lib/sheet-tab-activity')

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }
runMigrations()

let failures = 0
function check(label: string, fn: () => void) {
  try { fn(); console.log('ok  ', label) } catch (e) {
    failures++
    console.log('FAIL', label, '\n ', (e as Error).stack)
  }
}

const uid = uuid()
db.prepare('INSERT INTO users (id,password_hash) VALUES (?,?)').run(uid, 'x')
const tid = uuid()
db.prepare('INSERT INTO tables (id,user_id,name) VALUES (?,?,?)').run(tid, uid, 'Leads')
const sheet = (position: number, testOf: string | null = null) => {
  const id = uuid()
  db.prepare('INSERT INTO sheets (id,table_id,user_id,name,position,test_of) VALUES (?,?,?,?,?,?)')
    .run(id, tid, uid, `S${position}`, position, testOf)
  return id
}
const aiRun = (sheetId: string, status: string, setupOnly = 0) => {
  const id = uuid()
  db.prepare(`INSERT INTO ai_runs (id,sheet_id,user_id,column_name,prompt,model,status,setup_only)
    VALUES (?,?,?,'Fit','p','m',?,?)`).run(id, sheetId, uid, status, setupOnly)
  return id
}
const httpRun = (sheetId: string, status: string, setupOnly = 0) => {
  const id = uuid()
  db.prepare(`INSERT INTO http_runs (id,sheet_id,user_id,status,master_column_name,setup_only)
    VALUES (?,?,?,?,'Data',?)`).run(id, sheetId, uid, status, setupOnly)
  return id
}
const setStatus = (runs: 'ai_runs' | 'http_runs', id: string, status: string) =>
  db.prepare(`UPDATE ${runs} SET status = ? WHERE id = ?`).run(status, id)

const [busy, pausedOnly, quiet] = [sheet(0), sheet(1), sheet(2)]
const copy = sheet(3, busy)
// busy: an AI run going, an HTTP run waiting to start (pending) and a paused HTTP run.
const going = aiRun(busy, 'running')
const pending = httpRun(busy, 'pending')
httpRun(busy, 'paused')
// pausedOnly: one paused AI run, and a finished one.
const paused = aiRun(pausedOnly, 'paused')
httpRun(pausedOnly, 'completed')
// quiet: finished runs and setup-only ones (a setup kept as a version), never runs anyone waits for.
aiRun(quiet, 'failed')
httpRun(quiet, 'cancelled')
aiRun(quiet, 'running', 1)
httpRun(quiet, 'running', 2)
// The test copy's own run counts on the copy, not on the sheet it tests.
aiRun(copy, 'running')

type Counts = { id: string; runs_going: number; runs_paused: number; adding_rows: number }
const countsOf = (id: string) => {
  const s = (listSheets(tid, uid) as unknown as Counts[]).find(x => x.id === id)!
  return { going: s.runs_going, paused: s.runs_paused }
}

check('the sheet list counts each sheet\'s runs going now and paused', () => {
  assert.deepEqual(countsOf(busy), { going: 2, paused: 1 })
  assert.deepEqual(countsOf(pausedOnly), { going: 0, paused: 1 })
  assert.deepEqual(countsOf(quiet), { going: 0, paused: 0 }, 'finished and setup-only runs')
  assert.equal(listSheets(tid, uid).length, 3, 'the test copy is no tab')
  const one = getSheetForClient(copy, uid) as Counts
  assert.deepEqual({ going: one.runs_going, paused: one.runs_paused }, { going: 1, paused: 0 })
})

check('another account\'s run on the same sheet id is never counted', () => {
  const other = uuid()
  db.prepare('INSERT INTO users (id,password_hash) VALUES (?,?)').run(other, 'y')
  db.prepare(`INSERT INTO ai_runs (id,sheet_id,user_id,column_name,prompt,model,status)
    VALUES (?,?,?,'Fit','p','m','running')`).run(uuid(), quiet, other)
  assert.deepEqual(countsOf(quiet), { going: 0, paused: 0 })
})

check('the tab list key moves when a run starts, pauses, resumes or ends, not while it fills rows', () => {
  let key = sheetListKey(tid, uid)
  const moved = (what: string) => {
    const now = sheetListKey(tid, uid)
    assert.notEqual(now, key, what)
    key = now
  }
  db.prepare('UPDATE ai_runs SET processed_rows = processed_rows + 5, total_rows = 100 WHERE id = ?').run(going)
  db.prepare('UPDATE http_runs SET processed_rows = 7 WHERE id = ?').run(pending)
  assert.equal(sheetListKey(tid, uid), key, 'progress alone')
  const started = aiRun(quiet, 'pending')
  moved('a run started on another sheet')
  setStatus('ai_runs', started, 'running')
  assert.equal(sheetListKey(tid, uid), key, 'pending to running: still going')
  setStatus('ai_runs', started, 'paused')
  moved('paused')
  setStatus('ai_runs', started, 'running')
  moved('resumed')
  setStatus('ai_runs', started, 'completed')
  moved('ended')
  setStatus('ai_runs', paused, 'cancelled')
  moved('a paused run stopped')
  assert.deepEqual(countsOf(pausedOnly), { going: 0, paused: 0 })
})

check('the counts read the partial status indexes, never a whole run table', () => {
  const plan = (db.prepare(`EXPLAIN QUERY PLAN SELECT ${TAB_ACTIVITY_COLUMNS} FROM sheets WHERE table_id = ?
      AND user_id = ?`).all(tid, uid) as Array<{ detail: string }>).map(p => p.detail)
  assert.ok(plan.some(d => d.includes('idx_ai_runs_active')), plan.join(' | '))
  assert.ok(plan.some(d => d.includes('idx_http_runs_active')), plan.join(' | '))
  assert.ok(!plan.some(d => /^SCAN (ai_runs|http_runs)\b/.test(d)), plan.join(' | '))
  assert.ok(!plan.some(d => /idx_(ai|http)_runs_user\b/.test(d)), plan.join(' | '))
})

check('the dot: green while a run is going or rows are being added, gray while runs are only paused', () => {
  assert.equal(tabActivity({}), null)
  assert.equal(tabActivity({ runs_going: 0, runs_paused: 0, adding_rows: 0 }), null)
  assert.deepEqual(tabActivity({ runs_going: 1, runs_paused: 0 }), { state: 'going', label: '1 run going' })
  assert.deepEqual(tabActivity({ runs_going: 2, runs_paused: 1 }),
    { state: 'going', label: '2 runs going, 1 paused' })
  assert.deepEqual(tabActivity({ runs_paused: 1 }), { state: 'paused', label: '1 run paused' })
  assert.deepEqual(tabActivity({ runs_paused: 3 }), { state: 'paused', label: '3 runs paused' })
  assert.deepEqual(tabActivity({ adding_rows: 1 }), { state: 'going', label: 'Rows are being added' })
  assert.deepEqual(tabActivity({ runs_paused: 1, adding_rows: 1 }),
    { state: 'going', label: '1 run paused. Rows are being added' })
})

if (failures) { console.error(`${failures} check(s) failed`); process.exit(1) }
console.log('sheet-tab-activity: all checks passed')
