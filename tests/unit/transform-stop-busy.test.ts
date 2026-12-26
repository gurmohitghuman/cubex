// Over 200 lines: the stopped-transform cases share one lock holder (a worker), the page fault and the checks of
// data_version and rows; split, each part would build them again.
// transform_column stopped on an error, further cases (services/column-transform.ts, column-transform-passes.ts).
// Another connection takes the write lock after the first page and holds it past busy_timeout: the second page fails
// with SQLITE_BUSY after one such wait (a longer one would get the lock), the call answers next_cursor and rows_done
// in words naming it, data_version moves once the lock is let go (tried again on a timer, never waiting on the event
// loop), and going on with the cursor changes every row once. A sort marks the record: the same call is refused,
// without its cursor or with it, writing nothing, until
// restart: true starts over. When the data_version write itself meets the lock (held on and on), it never waits on
// the event loop: tried with SQLite's busy wait off, refused at once and tried again on a timer (busy-free-tries.ts),
// the call answering while the lock is still held, and it moves once the lock is let go, with no other call. The loop's
// longest stretch is printed, not bounded: a busy machine stretches it (loop-watch.ts). Where a server makes the -wal
// file its full size at start (Windows), so does this, after the migrations: no write in that case grows it (on the
// Windows runner a commit that did could wait on the OS, off the CPU). A hold of 50 ms or more prints the transactions
// in it.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { Worker } from 'node:worker_threads'
import { v4 as uuid } from 'uuid'
import dbMod from '../../server/src/lib/db'
import migMod from '../../server/src/db/migrate'
import apiConstMod from '../../server/src/lib/api-v1-constants'
import transformMod from '../../server/src/services/column-transform'
import sortMod from '../../server/src/services/sheet-sort'
import { transformPageFault } from './transform-page-fault'
import { moved } from './transform-pass-words'
import { heldText, loopWatch } from './loop-watch'
import { busyFreeTries } from './busy-free-tries'
import { sizeWalLikeAServer, sqliteWriteProbe, transactionLine, walGrowth } from './sqlite-write-probe'
import { caughtUp, toTheEnd } from './transform-to-end'
import { passed } from './ends-on-its-own'
const { db } = dbMod as typeof import('../../server/src/lib/db')
const tries = busyFreeTries(db)
const { runMigrations } = migMod as typeof import('../../server/src/db/migrate')
const { TRANSFORM_MAX_CALL_MS } = apiConstMod as typeof import('../../server/src/lib/api-v1-constants')
const { transformColumn } = transformMod as typeof import('../../server/src/services/column-transform')
const { physicalSortSheet } = sortMod as typeof import('../../server/src/services/sheet-sort')

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }
runMigrations()
const walSized = sizeWalLikeAServer(db, process.env.DB_PATH!)
console.warn = () => {}
const requireHere = createRequire(import.meta.url)
const fault = transformPageFault(db)
const probe = sqliteWriteProbe(db, process.env.DB_PATH!)

let failures = 0
async function check(label: string, fn: () => void | Promise<void>) {
  try { await fn(); console.log('ok  ', label) }
  catch (e) { failures++; console.log('FAIL', label, '\n ', (e as Error).stack) }
}

const ROWS = 1000
const uid = uuid(), tid = uuid(), busy = uuid(), sorted = uuid(), late = uuid()
db.prepare('INSERT INTO users (id,password_hash) VALUES (?,?)').run(uid, 'x')
db.prepare('INSERT INTO tables (id,user_id,name) VALUES (?,?,?)').run(tid, uid, 'T')
const addSheet = db.prepare('INSERT INTO sheets (id,table_id,user_id,name,position,column_order) VALUES (?,?,?,?,?,?)')
const insert = db.prepare('INSERT INTO rows (id,sheet_id,user_id,row_index,data) VALUES (?,?,?,?,?)')
// late: one page, so its call ends after it.
for (const [n, id] of [busy, sorted, late].entries()) {
  addSheet.run(id, tid, uid, `S${n}`, n, JSON.stringify(['T']))
  db.transaction(() => {
    for (let i = 0; i < (id === late ? 100 : ROWS); i++) insert.run(uuid(), id, uid, i, JSON.stringify({ T: `t${i}` }))
  }).immediate()
}
const again = (sheetId: string) => ({ sheetId, operation: 'template' as const, template: '{{T}}-x', targetColumn: 'T' })
const dataVersion = (id: string) => db.prepare('SELECT data_version FROM sheets WHERE id = ?').pluck().get(id) as number
const suffixed = (id: string, glob: string) => db.prepare(`SELECT count(*) FROM rows WHERE sheet_id = ?
  AND json_extract(data, '$.T') GLOB ?`).pluck().get(id, glob) as number
const records = (id: string) => db.prepare('SELECT count(*) FROM transform_passes WHERE sheet_id = ?').pluck().get(id)
// data_version past `before` within 5 s.
async function movedFrom(id: string, before: number) {
  for (const until = Date.now() + 5000; dataVersion(id) === before && Date.now() < until;) {
    await new Promise(r => setTimeout(r, 50))
  }
  return dataVersion(id) > before
}
const stoppedOn = async (id: string) => {
  await caughtUp()
  fault.arm(251)
  try { return await transformColumn(uid, again(id)) } finally { fault.disarm() }
}

// Another connection, in a thread of its own: it opens the database and says it is ready, then once told
// (flag 0) it takes the write lock, says so (flag 1) and holds it until told to let go (30 s at most). Ready before
// the call starts, so telling it waits only for the lock.
// With `waitMs` it lets go by itself too: a second connection of its own waits for the lock as long as the call's page
// may, from the same moment, and half as long again after that one gave up the lock is free. So a page that waits
// longer than it may gets the lock, on a slow machine as on a fast one.
// That wait used to cover the thread starting and loading SQLite too, the test's own wait counted as the event
// loop held: 31 to 38 ms of the 36 to 41 ms measured on Linux; the Windows runner once measured 489 ms in all.
async function lockHolder(waitMs = 0) {
  const flags = new Int32Array(new SharedArrayBuffer(8))
  const worker = new Worker(`const { workerData, parentPort } = require('node:worker_threads');
    const Database = require(workerData.sqlite);
    const f = new Int32Array(workerData.flags.buffer);
    const db = new Database(workerData.dbPath);
    const second = new Database(workerData.dbPath, { timeout: workerData.waitMs });
    parentPort.postMessage('ready');
    Atomics.wait(f, 0, 0);
    db.exec('BEGIN IMMEDIATE');
    Atomics.store(f, 1, 1); Atomics.notify(f, 1);
    const t0 = performance.now();
    if (workerData.waitMs) try { second.exec('BEGIN IMMEDIATE') } catch { /* it gave up */ }
    Atomics.wait(f, 0, 1, workerData.waitMs ? (performance.now() - t0) / 2 : 30_000);
    db.exec('ROLLBACK'); db.close(); second.close();`, { eval: true, workerData: { flags, waitMs,
    sqlite: requireHere.resolve('better-sqlite3'), dbPath: process.env.DB_PATH } })
  const exited = new Promise((resolve, reject) => { worker.on('exit', resolve); worker.on('error', reject) })
  await new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject) })
  // How long telling it held this thread, printed: the test's own wait, inside the event loop's longest stretch.
  let lockMs = 0
  const letGo = () => { Atomics.store(flags, 0, 2); Atomics.notify(flags, 0) }
  return { exited, letGo, lockMs: () => lockMs, lockNow() {
    const t0 = performance.now()
    Atomics.store(flags, 0, 1); Atomics.notify(flags, 0)
    // 'not-equal': it took the lock before this wait began.
    assert.notEqual(Atomics.wait(flags, 1, 0, 3000), 'timed-out', 'the other connection took the lock')
    lockMs = Math.round(performance.now() - t0)
  } }
}
// The lock is taken where the call first reads the WAL's size (or checkpoints) once its first page wrote a row.
async function lockedAfterFirstPage(holder: Awaited<ReturnType<typeof lockHolder>>, id: string) {
  await caughtUp()
  const [pragma, prepare] = [db.pragma, db.prepare]
  let armed = true, wrote = false
  db.prepare = ((sql: string) => {
    const stmt = prepare.call(db, sql)
    if (!sql.startsWith('UPDATE rows SET data = json_set(data, ?, ?)')) return stmt
    const run = stmt.run.bind(stmt)
    return Object.assign(stmt, { run: (...a: unknown[]) => { wrote = true; return run(...a) } })
  }) as typeof db.prepare
  db.pragma = ((src: string, opts?: object) => {
    if (armed && wrote && src.startsWith('wal_checkpoint')) { armed = false; holder.lockNow() }
    return pragma.call(db, src, opts)
  }) as typeof db.pragma
  try { return await transformColumn(uid, again(id)) } finally { db.pragma = pragma; db.prepare = prepare }
}

// How often the data_version write is refused before the lock is let go: every half second, so over 3 s.
const REFUSALS = 7

async function main() {
  await check('a second page that waits out busy_timeout on another connection\'s lock: next_cursor and '
    + 'rows_done, in words naming SQLITE_BUSY; data_version moved; going on changes every row once', async () => {
    // The page waits this long for the lock: less than a server's 5 s, but past the call's own 2 s too
    // (TRANSFORM_MAX_CALL_MS), so the answer is the lock's, not the limit's.
    const waitMs = TRANSFORM_MAX_CALL_MS + 200
    const holder = await lockHolder(waitMs)
    const before = dataVersion(busy)
    const t0 = Date.now()
    const wait = db.pragma('busy_timeout', { simple: true })
    db.pragma(`busy_timeout = ${waitMs}`)
    let out: Awaited<ReturnType<typeof transformColumn>>
    try { out = await lockedAfterFirstPage(holder, busy) } finally {
      db.pragma(`busy_timeout = ${wait}`)
      holder.letGo()
    }
    console.log(`      answered after ${Date.now() - t0} ms`)
    await holder.exited
    assert.ok('stopped' in out, JSON.stringify(out))
    const cursor = out.stopped.next_cursor
    assert.deepEqual(out.stopped, { error: 'Stopped on an error after 250 rows: the sheet was busy (SQLITE_BUSY). '
      + `Those rows are written. Call transform_column again with the same arguments and cursor set to "${cursor}" `
      + 'to go on. Don\'t start over without cursor: that would apply the operation to those rows again.',
    next_cursor: cursor, rows_done: 250, wrote: 250 })
    assert.ok(await movedFrom(busy, before), 'data_version moved')
    assert.equal(suffixed(busy, 't*-x'), 250)
    assert.ok('unfinished' in await transformColumn(uid, again(busy)))
    assert.deepEqual(await toTheEnd(uid, { ...again(busy), cursor }),
      { ok: { updated: ROWS - 250, created_column: null } })
    assert.equal(suffixed(busy, 't*-x'), ROWS)
    assert.equal(suffixed(busy, '*-x-x'), 0)
  })

  await check('a sort marks the record: the call is refused without its cursor and with it, writing nothing; '
    + 'restart: true runs', async () => {
    const out = await stoppedOn(sorted)
    assert.ok('stopped' in out, JSON.stringify(out))
    assert.ok('unfinished' in await transformColumn(uid, again(sorted)))
    assert.ok('ok' in await physicalSortSheet(sorted, uid, 'T', 'desc'))
    assert.equal(records(sorted), 1, 'kept, marked')
    assert.deepEqual(await transformColumn(uid, again(sorted)), moved('T', 250))
    assert.deepEqual(await transformColumn(uid, { ...again(sorted), cursor: out.stopped.next_cursor }),
      moved('T', 250))
    assert.equal(suffixed(sorted, 't*-x'), 250, 'nothing written')
    assert.deepEqual(await toTheEnd(uid, { ...again(sorted), restart: true }),
      { ok: { updated: ROWS, created_column: null } })
    assert.equal(records(sorted), 0)
  })

  await check('the data_version write meeting a lock held on and on never holds the event loop: it is tried '
    + 'again, and moves once the lock is let go', async () => {
    // The call's one page commits, then the other connection takes the lock and holds it past the call's answer, until
    // the write has been refused 7 times, over 3 s: it goes on trying (for a minute: TRANSFORM_SETTLE_TRIES).
    const holder = await lockHolder()
    const before = dataVersion(late)
    const triesBefore = tries.count()
    let refused = 0
    const grown = walGrowth(process.env.DB_PATH!, walSized)
    const watch = loopWatch(probe.records)
    await watch.ready
    let watched: ReturnType<typeof watch> | undefined
    try {
      const out = await lockedAfterFirstPage(holder, late)
      assert.deepEqual(out, { ok: { updated: 100, created_column: null } })
      assert.equal(dataVersion(late), before, 'not yet: the lock is still held')
      for (const end = Date.now() + 20_000; tries.count() - triesBefore < REFUSALS && Date.now() < end;) {
        await new Promise(r => setTimeout(r, 10))
      }
      holder.letGo()
      await holder.exited
      refused = tries.count() - triesBefore
      assert.ok(await movedFrom(late, before), 'data_version moved once the lock was let go')
    } finally {
      holder.letGo()
      // Printed when the case fails too.
      watched = watch()
      console.log(`      ${heldText(watched)} (of it, ${holder.lockMs()} ms the test's own wait for the other `
        + 'connection to take the lock)')
      if (watched.ownMs >= 50) console.log(`      in it: ${watched.inside.map(transactionLine).join(' | ') || 'none'}`)
    }
    assert.equal(grown(probe.records()), '', 'writes that grew the -wal file')
    assert.ok(refused >= REFUSALS, `tries with the busy wait off while the lock was held: ${refused}`)
  })
}

main()
  .catch(e => { failures++; console.log('FAIL threw', e) })
  .finally(() => {
    if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1) }
    console.log('All transform-stop-busy assertions passed.')
    passed()
  })
