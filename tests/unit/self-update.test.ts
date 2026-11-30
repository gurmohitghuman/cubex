// Over 200 lines: one install folder walked through every refusal and read-back in turn, each step on the last.
// Settings' "Update now" (lib/self-update*.ts, routes/settings-version.ts), on a folder laid out like an install
// (self-update-kit.ts): where the updater starts on each platform and with what environment, the lock a start takes
// (a pid lock left untouched doesn't hold), how this install updates, each refusal (no newer release, an update
// or an install already running, runs going; a paused run doesn't count), a start recorded, a start that couldn't
// start, how a run reads back, and the route's answers. Real runs and the hold on runs: self-update-run.test.ts.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { v4 as uuid } from 'uuid'
import { deadPid, finish, fresh, gone, has, home, installed, ok, put, script } from './self-update-kit'

const { db } = await import('../../server/src/lib/db')
const { runMigrations } = await import('../../server/src/db/migrate')
const su = await import('../../server/src/lib/self-update')
const lk = await import('../../server/src/lib/self-update-lock')
const st = await import('../../server/src/lib/self-update-start')
const routeMod = await import('../../server/src/routes/settings-version')
const { keepReleaseAnswer } = await import('../../server/src/lib/release-store')
runMigrations()
console.error = () => {}

const uid = uuid(), sid = uuid(), tid = uuid()
db.prepare('INSERT INTO users (id, password_hash) VALUES (?, ?)').run(uid, 'x')
db.prepare('INSERT INTO tables (id, user_id, name) VALUES (?, ?, ?)').run(tid, uid, 'T')
db.prepare('INSERT INTO sheets (id, table_id, user_id, name) VALUES (?, ?, ?, ?)').run(sid, tid, uid, 'S')
const run = (state: string) => {
  const id = uuid()
  db.prepare(`INSERT INTO ai_runs (id, sheet_id, user_id, column_name, prompt, model, status)
    VALUES (?, ?, ?, 'A', 'p', 'm', ?)`).run(id, sid, uid, state)
  return id
}

await ok('the updater starts outside the service on each platform: a unit of its own only beside Cubex\'s own unit',
  () => {
  const own = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/cubex.service\n'
  const runner = '0::/system.slice/actions.runner.gurmohitghuman-cubex.runner.service\n'
  assert.equal(st.starterFor('linux', { INVOCATION_ID: 'x' }, own), 'systemd')
  assert.equal(st.starterFor('linux', { INVOCATION_ID: 'x' }, '1:name=systemd:/user.slice/cubex.service\r\n'),
    'systemd', 'cgroup v1')
  assert.equal(st.starterFor('linux', { INVOCATION_ID: 'x', CUBEX_SERVICE_UNIT: 'cubex-2' },
    '0::/user.slice/cubex-2.service'), 'systemd', 'a unit named otherwise')
  // Started from another unit (a CI runner's): the installer starts Cubex again from inside the updater, which a
  // unit of the updater's own would stop as it ends.
  assert.equal(st.starterFor('linux', { INVOCATION_ID: 'x' }, runner), 'detached')
  assert.equal(st.starterFor('linux', { INVOCATION_ID: 'x' }, null), 'detached')
  assert.equal(st.starterFor('linux', {}, own), 'detached')
  assert.equal(st.starterFor('darwin', { INVOCATION_ID: 'x' }, own), 'detached')
  assert.equal(st.starterFor('win32', {}), 'windows')
})

await ok("the updater's environment: none of the server's own markers, the rest kept; a $ doubled for systemd", () => {
  const env = st.updaterEnv({ PATH: '/bin', HTTPS_PROXY: 'http://proxy:3128', CUBEX_DB_CHECKED: '/d/cubex.db',
    CUBEX_WAL_WATCHED: '/d/cubex.db', INVOCATION_ID: 'abc', JOURNAL_STREAM: '8:1', NOTIFY_SOCKET: '/run/n' },
  '/home/me/.cubex')
  assert.deepEqual(env, { PATH: '/bin', HTTPS_PROXY: 'http://proxy:3128', CUBEX_HOME: '/home/me/.cubex' })
  const args = st.systemdRunArgs('cubex-update-1', '/srv/$HOME/c', '/srv/$HOME/c/cubex-update-run.sh', 'v0.8.46',
    'v0.8.47')
  assert.deepEqual(args.slice(-5), ['/bin/sh', '/srv/$$HOME/c/cubex-update-run.sh', '/srv/$$HOME/c', 'v0.8.46',
    'v0.8.47'])
  assert.ok(args.includes('--setenv=CUBEX_HOME=/srv/$HOME/c'), 'a value, not a command word: as it is')
})

await ok('a lock holds while its updater lives and touches it, or two minutes after a start', () => {
  const now = Date.parse('2026-11-26T12:00:00Z')
  const clock = { now }
  const lock = (text: string | null, writtenAt: number | null = now - 30_000) => ({ text, writtenAt })
  assert.equal(lk.lockHeld(lock(null), clock), false)
  assert.equal(lk.lockHeld(lock(`${process.pid}\n`), clock), true)
  assert.equal(lk.lockHeld(lock('123\n'), { ...clock, isAlive: () => false }), false)
  // Untouched for over two minutes: the updater is gone, whatever program has its pid now (a restart midway).
  const living = { ...clock, isAlive: () => true }
  assert.equal(lk.lockHeld(lock('123\n', now - 110_000), living), true)
  assert.equal(lk.lockHeld(lock('123\n', now - 130_000), living), false)
  assert.equal(lk.lockHeld(lock('123\n', null), living), false)
  // Untouched while its pid lives, with the sighting kept: held 45 s from when first seen so (a computer that just
  // woke, its updater's waits stopped while it slept), then gone; touched again meanwhile, held as any touched lock.
  let seen: { key: string; since: number } | null = null
  const kept = (at: number) => ({ now: at, isAlive: () => true, firstUntouched: (key: string) => {
    if (seen?.key !== key) seen = { key, since: at }
    return seen.since
  } })
  const asleep = lock('123\n', now - 130_000)
  assert.equal(lk.lockHeld(asleep, kept(now)), true)
  assert.equal(lk.lockHeld(asleep, kept(now + 40_000)), true)
  assert.equal(lk.lockHeld(asleep, kept(now + 46_000)), false)
  assert.equal(lk.lockHeld(lock('123\n', now + 50_000), kept(now + 52_000)), true)
  // Empty: the updater writing its pid this instant, held as a start.
  assert.equal(lk.lockHeld(lock(''), clock), true)
  assert.equal(lk.lockHeld(lock('', now - 130_000), clock), false)
  assert.equal(lk.lockHeld(lock('starting 2026-11-26T11:59:00.000Z\n'), clock), true)
  assert.equal(lk.lockHeld(lock('starting 2026-11-26T11:57:00.000Z\n'), clock), false)
  // A clock set back an hour doesn't stretch a start's two minutes.
  assert.equal(lk.lockHeld(lock('starting 2026-11-26T13:00:00.000Z\n'), clock), false)
  assert.equal(lk.lockHeld(lock('junk'), clock), false)
  // As read from the folder: its text and when it was written.
  put('update.lock', `${process.pid}\n`)
  const read = lk.readLock(home)
  assert.equal(read.text, `${process.pid}\n`)
  assert.ok(read.writtenAt !== null && Math.abs(read.writtenAt - Date.now()) < 60_000, String(read.writtenAt))
  assert.equal(lk.lockHeld(read, lk.clockAt()), true)
  // The server keeps its sighting across reads: an untouched lock of a live pid, held, then gone 45 s on.
  const then = Date.now() - 130_000
  fs.utimesSync(path.join(home, 'update.lock'), then / 1000, then / 1000)
  const t0 = Date.now()
  assert.equal(lk.lockHeld(lk.readLock(home), lk.clockAt(t0)), true)
  assert.equal(lk.lockHeld(lk.readLock(home), lk.clockAt(t0 + 30_000)), true)
  assert.equal(lk.lockHeld(lk.readLock(home), lk.clockAt(t0 + 46_000)), false)
  gone('update.lock')
})

await ok('how this install updates: the button, pinned to a ref, a source checkout', () => {
  assert.equal(su.updateHow(), 'button')
  put('install.env', "CUBEX_REF='stable'\n")
  assert.equal(su.updateHow(), 'button')
  put('install.env', "CUBEX_REF='v0.8.40'\n")
  assert.equal(su.updateHow(), 'pinned')
  gone('install.env')
  installed(false)
  if (!fs.existsSync('/.dockerenv')) assert.equal(su.updateHow(), 'source')
  installed(true)
})

await ok('refused: no newer release, another way to update, an install running, runs going (a paused one is fine)',
  () => {
  fresh()
  for (const latest of [null, 'v0.8.46', 'v0.8.45', 'main']) {
    assert.equal((su.startUpdate(latest, uid) as { fail?: string }).fail, 'current', String(latest))
  }
  put('install.env', "CUBEX_REF='v0.8.40'\n")
  const pinned = su.startUpdate('v0.8.47', uid) as { fail: string; message: string }
  assert.equal(pinned.fail, 'how')
  assert.match(pinned.message, /cubex update --ref/)
  gone('install.env')
  // `cubex update` in a terminal holds the installer's own lock.
  fs.mkdirSync(path.join(home, '.install-lock'))
  const installing = su.startUpdate('v0.8.47', uid) as { fail: string; message: string }
  assert.equal(installing.fail, 'running')
  assert.match(installing.message, /Another install or update is running .* delete .*\.install-lock and try again/)
  gone('.install-lock')
  const going = run('running')
  const out = su.startUpdate('v0.8.47', uid) as { fail: string; message: string }
  assert.equal(out.fail, 'runs')
  assert.match(out.message, /A run is going/)
  db.prepare("UPDATE ai_runs SET status = 'paused' WHERE id = ?").run(going)
  const calls: unknown[] = []
  su.setUpdateStartForTests((...a) => { calls.push(a) })
  assert.ok('ok' in su.startUpdate('v0.8.47', uid))
  assert.equal(calls.length, 1)
  db.prepare('DELETE FROM ai_runs').run()
})

await ok('a start: the script copied, the versions kept, the lock taken; a second start refused', () => {
  fresh()
  const calls: unknown[][] = []
  su.setUpdateStartForTests((...a) => { calls.push(a) })
  const out = su.startUpdate('v0.8.47', uid)
  assert.ok('ok' in out, JSON.stringify(out))
  assert.deepEqual({ state: out.ok.state, from: out.ok.from, to: out.ok.to }, { state: 'running', from: 'v0.8.46',
    to: 'v0.8.47' })
  assert.deepEqual(calls.map(c => c.slice(0, 5)), [[st.updaterStarter(), home, script, 'v0.8.46', 'v0.8.47']])
  assert.ok(fs.existsSync(script))
  assert.match(fs.readFileSync(path.join(home, 'update.lock'), 'utf8'), /^starting /)
  assert.equal((su.startUpdate('v0.8.47', uid) as { fail?: string }).fail, 'running')
  su.setUpdateStartForTests(null)
})

await ok("a start that couldn't start: nothing kept and no failed update to show, the reason said", () => {
  fresh()
  su.setUpdateStartForTests(() => { throw new st.UpdateStartError("systemd couldn't start the update (no bus).") })
  const out = su.startUpdate('v0.8.47', uid) as { fail: string; message: string }
  assert.equal(out.fail, 'start')
  assert.equal(out.message, "systemd couldn't start the update (no bus). Run cubex update on the computer Cubex runs "
    + 'on.')
  assert.ok(!has('update.lock') && !has('update-status.json'))
  assert.equal(su.updateRun(), null)
  su.setUpdateStartForTests(null)
})

await ok("a detached updater that couldn't start after all: said at once in its log, the lock let go", () => {
  fresh()
  su.setUpdateStartForTests((_starter, _home, _script, _from, _to, gone) => { gone('spawn /bin/sh EAGAIN') })
  assert.ok('ok' in su.startUpdate('v0.8.47', uid))
  const r = su.updateRun()!
  assert.deepEqual([r.state, r.code, r.log], ['failed', null, "The update couldn't start: spawn /bin/sh EAGAIN"])
  assert.ok(!has('update.lock'))
  su.setUpdateStartForTests(null)
})

await ok('how a run reads back: done, failed with its last lines, gone without a word, running', () => {
  fresh()
  put('update-status.json', '{"from":"v0.8.46","to":"v0.8.47","started_at":"x","code":0,"ended_at":"y"}')
  assert.equal(su.updateRun()!.state, 'done')
  const lines = Array.from({ length: 20 }, (_, i) => `\u001b[32mline ${i}\u001b[0m`).join('\n')
  put('update.log', `${lines}\n\nThe new version didn't start, so the previous one is back.\n`)
  put('update-status.json', '\uFEFF{"from":"v0.8.46","to":"v0.8.47","code":2}')
  const failed = su.updateRun()!
  assert.equal(failed.state, 'failed')
  assert.equal(failed.code, 2)
  assert.ok(!failed.log.includes('\u001b') && failed.log.endsWith('the previous one is back.'), failed.log)
  assert.equal(failed.log.split('\n').length, 15)
  // As Windows PowerShell writes it: UTF-8 with a byte order mark (bin/cubex-update-run.ps1).
  put('update.log', '\uFEFFInstalling Cubex\r\nThe new version didn\'t start, so the previous one is back.\r\n')
  assert.equal(su.updateRun()!.log, 'Installing Cubex\nThe new version didn\'t start, so the previous one is back.')
  // Ended with its lines kept (Windows): those, though Cubex, started by the update, went on writing to update.log.
  put('update-status.json', JSON.stringify({ from: 'v0.8.46', to: 'v0.8.47', code: 1,
    log: '\uFEFFBuilt Cubex\nThe new version didn\'t start, so the previous one is back.' }))
  put('update.log', 'Built Cubex\nThe new version didn\'t start, so the previous one is back.\nCubex server running\n')
  assert.equal(su.updateRun()!.log, 'Built Cubex\nThe new version didn\'t start, so the previous one is back.')
  put('update-status.json', '{"from":"v0.8.46","to":"v0.8.47","started_at":"x"}')
  put('update.lock', `${deadPid()}\n`)
  assert.deepEqual([su.updateRun()!.state, su.updateRun()!.code], ['failed', null])
  put('update.lock', `${process.pid}\n`)
  assert.equal(su.updateRun()!.state, 'running')
  for (const junk of ['not json', 'null', '7', '"text"']) {
    put('update-status.json', junk)
    assert.equal(su.updateRun(), null, junk)
  }
})

type Handle = (req: object, res: object) => unknown
type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Handle }> } }
const post = ((routeMod as unknown as { default: { stack: Layer[] } }).default.stack
  .find(l => l.route?.path === '/version/update' && l.route.methods.post)!).route!.stack[0].handle
const call = () => {
  const res = { code: 200, body: null as any,
    status(c: number) { this.code = c; return this }, json(b: unknown) { this.body = b; return this } }
  post({ userId: uid, body: {} }, res)
  return res
}

await ok('the route: 400 naming what to run elsewhere, 409 with nothing newer, 500 with why, 202 with how it goes',
  () => {
  fresh()
  installed(false)
  if (!fs.existsSync('/.dockerenv')) {
    const r = call()
    assert.equal(r.code, 400)
    assert.match(r.body.error, /source checkout/)
  }
  installed(true)
  assert.equal(call().code, 409)
  const at = new Date().toISOString()
  keepReleaseAnswer(uid, { version: 'v0.8.47', published_at: null, checked_at: at }, at)
  su.setUpdateStartForTests(() => { throw new st.UpdateStartError("Windows couldn't start the update (denied).") })
  const refused = call()
  assert.equal(refused.code, 500)
  assert.match(refused.body.error, /^Windows couldn't start the update \(denied\)\. Run cubex update/)
  su.setUpdateStartForTests(() => {})
  const r = call()
  assert.equal(r.code, 202, JSON.stringify(r.body))
  assert.equal(r.body.self_update.how, 'button')
  assert.equal(r.body.self_update.run.state, 'running')
  assert.equal(r.body.self_update.run.to, 'v0.8.47')
  su.setUpdateStartForTests(null)
})

finish('self-update')
