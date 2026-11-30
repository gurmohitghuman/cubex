// Settings' "Update now" for real (lib/self-update*.ts), on a folder laid out like an install (self-update-kit.ts).
// On Linux and macOS: bin/cubex-update-run.sh runs a stand-in `cubex update` outside the server, which fails, then
// succeeds, without the server's own markers in its environment (a Cubex the update starts would otherwise skip its
// database check); and a systemd-run that fails starts nothing, since an updater left in Cubex's own service would end
// with it midway. Everywhere: while an update holds its lock, no run starts or resumes, and once it ends they do.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { v4 as uuid } from 'uuid'
import { finish, fresh, has, home, ok, put, script, standInCli, status, until } from './self-update-kit'

const { db } = await import('../../server/src/lib/db')
const { runMigrations } = await import('../../server/src/db/migrate')
const { DB_CHECKED_ENV } = await import('../../server/src/lib/constants')
const su = await import('../../server/src/lib/self-update')
const lk = await import('../../server/src/lib/self-update-lock')
const st = await import('../../server/src/lib/self-update-start')
const { asRunStart } = await import('../../server/src/services/run-seed')
const { resumeRun } = await import('../../server/src/services/run-lifecycle')
runMigrations()
console.error = () => {}

const uid = uuid(), sid = uuid(), tid = uuid()
db.prepare('INSERT INTO users (id, password_hash) VALUES (?, ?)').run(uid, 'x')
db.prepare('INSERT INTO tables (id, user_id, name) VALUES (?, ?, ?)').run(tid, uid, 'T')
db.prepare('INSERT INTO sheets (id, table_id, user_id, name) VALUES (?, ?, ?, ?)').run(sid, tid, uid, 'S')

if (process.platform !== 'win32') {
  await ok('a real run: the script runs cubex update outside the server, then says how it ended', async () => {
    // Set here as in the server, once it has checked the database (lib/db.ts).
    assert.ok(process.env[DB_CHECKED_ENV], 'the marker is set')
    for (const [code, said] of [[3, 'failed'], [0, 'done']] as const) {
      fresh()
      standInCli(code, `echo "checked: \${${DB_CHECKED_ENV}:-none}"\nprintf '\\033[32mDownloading\\033[0m\\n'\n`)
      const out = su.startUpdate('v0.8.47', uid)
      assert.ok('ok' in out, JSON.stringify(out))
      assert.ok(await until(() => has('update-status.json') && 'code' in status() && !has('update.lock')),
        `the updater ended: ${fs.readFileSync(path.join(home, 'update-status.json'), 'utf8')}`)
      const r = su.updateRun()!
      assert.deepEqual([r.state, r.code, r.from, r.to], [said, code, 'v0.8.46', 'v0.8.47'])
      assert.equal(r.log, 'update update\nchecked: none\nDownloading')
    }
  })

  await ok("systemd-run failing starts nothing: no updater left in Cubex's own service to end with it", async () => {
    fresh()
    standInCli(0)
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'cubex-fake-systemd-'))
    const said = path.join(bin, 'args')
    fs.writeFileSync(path.join(bin, 'systemd-run'),
      `#!/bin/sh\nprintf '%s\\n' "$@" > '${said}'\necho 'Failed to connect to bus' >&2\nexit 1\n`)
    fs.chmodSync(path.join(bin, 'systemd-run'), 0o755)
    const pathBefore = process.env.PATH
    process.env.PATH = `${bin}${path.delimiter}${pathBefore}`
    try {
      su.setUpdateStartForTests((_starter, ...rest) => st.startUpdater('systemd', ...rest))
      const out = su.startUpdate('v0.8.47', uid) as { fail: string; message: string }
      assert.equal(out.fail, 'start', JSON.stringify(out))
      assert.match(out.message,
        /^systemd couldn't start the update outside Cubex's service \(Failed to connect to bus\)/)
      assert.deepEqual(fs.readFileSync(said, 'utf8').trim().split('\n').slice(-5),
        ['/bin/sh', script, home, 'v0.8.46', 'v0.8.47'])
      // Nothing started in its place: the script would have written update.log and its lock.
      await new Promise(r => setTimeout(r, 1_500))
      assert.ok(!has('update.log') && !has('update.lock') && !has('update-status.json'))
    } finally {
      process.env.PATH = pathBefore
      su.setUpdateStartForTests(null)
      fs.rmSync(bin, { recursive: true, force: true })
    }
  })
}

await ok('while an update holds its lock, no run starts or resumes; once it has ended, a start goes ahead',
  async () => {
  fresh()
  put('update.lock', `starting ${new Date().toISOString()}\n`)
  let worked = 0
  const work = async () => { worked++; return { started: true } }
  assert.deepEqual(await asRunStart(sid, uid, work), { fail: 'conflict', message: lk.UPDATING_MESSAGE })
  const paused = uuid()
  db.prepare(`INSERT INTO http_runs (id, sheet_id, user_id, config, status, master_column_name)
    VALUES (?, ?, ?, '{}', 'paused', 'A')`).run(paused, sid, uid)
  assert.deepEqual(await resumeRun('http', paused, uid, true), { fail: 'conflict', message: lk.UPDATING_MESSAGE })
  assert.equal(db.prepare('SELECT status FROM http_runs WHERE id = ?').pluck().get(paused), 'paused')
  assert.equal(worked, 0)
  fresh()
  assert.deepEqual(await asRunStart(sid, uid, work), { started: true })
  assert.equal(worked, 1)
})

finish('self-update-run')
