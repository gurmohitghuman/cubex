// Cubex as a Mac login item (bin/cubex-service.sh, launchd), against a stand-in launchctl on PATH that notes each
// call. macOS and Linux only: the script is bash.
// - service_stop notes the login item's pid, boots it out, disables it, and waits for that process itself to end,
//   since launchctl bootout lets go of the job while the server is still ending. A Cubex that isn't loaded stops
//   quietly too: launchctl print fails then, which under the script's pipefail must not end it before bootout.
// - launchd_start copes with a login item macOS is still removing after a bootout: listed by print, then gone for
//   kickstart (113), and refused by bootstrap meanwhile (5). It tries again, and gives up after 10 s with
//   launchctl's own words.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

if (process.platform === 'win32') {
  console.log('service-launchd: skipped on Windows (bash script)')
  process.exit(0)
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'service-launchd-'))
const bin = path.join(dir, 'bin')
fs.mkdirSync(bin)
const calls = path.join(dir, 'calls')
const state = path.join(dir, 'state') // loaded | exiting (booted out, still being removed) | gone (or no file)
const fails = path.join(dir, 'bootstrap-fails') // how many bootstraps fail before one works
fs.writeFileSync(path.join(bin, 'launchctl'), `#!/bin/sh
echo "$1" >> "${calls}"
s="$(cat "${state}" 2>/dev/null || echo gone)"
case "$1" in
  print) [ "$s" != gone ] || exit 113
    printf '\\tstate = running\\n'; [ -z "\${FAKE_PID:-}" ] || printf '\\tpid = %s\\n' "$FAKE_PID" ;;
  kickstart) if [ "$s" = exiting ]; then echo gone > "${state}"
      echo 'Could not find service "x" in domain for user gui: 501' >&2; exit 113; fi ;;
  bootstrap) n="$(cat "${fails}" 2>/dev/null || echo 0)"
    if [ "$n" != 0 ]; then echo $((n - 1)) > "${fails}"; echo 'Bootstrap failed: 5: Input/output error' >&2; exit 5; fi
    echo loaded > "${state}" ;;
esac
exit 0
`, { mode: 0o755 })

// Sources the script as bin/cubex does (set -euo pipefail), runs the given function, then prints "after".
function run(fn: string, env: Record<string, string> = {}) {
  const started = Date.now()
  const r = spawnSync('bash', ['-c', `set -euo pipefail
say() { echo "$@"; }
die() { echo "$@"; exit 1; }
source "$SCRIPT"
svc_vars
${fn}
echo after`], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SCRIPT:
    path.resolve('bin/cubex-service.sh'), CUBEX_HOME: dir, APP: '/opt/cubex', LOG: path.join(dir, 'log'),
    CONFIG: path.join(dir, 'config.env'), CUBEX_SERVICE: 'launchd', HOME: dir, ...env } })
  return { status: r.status, out: r.stdout, err: r.stderr, ms: Date.now() - started }
}
function setup(s: string | null, bootstrapFails = 0) {
  fs.rmSync(calls, { force: true })
  if (s) fs.writeFileSync(state, s); else fs.rmSync(state, { force: true })
  fs.writeFileSync(fails, String(bootstrapFails))
}
const made = () => fs.readFileSync(calls, 'utf8').trim().split('\n')

let failures = 0
async function check(label: string, fn: () => void | Promise<void>) {
  try { await fn(); console.log('ok  ', label) } catch (e) {
    failures++; console.log('FAIL', label, '\n ', (e as Error).message)
  }
}

try {
  await check('stop, not loaded (already stopped): it still boots out and disables, and the script goes on', () => {
    setup(null)
    const r = run('service_stop')
    assert.equal(r.status, 0, r.err)
    assert.match(r.out, /after/)
    assert.deepEqual(made(), ['print', 'bootout', 'disable'])
  })

  await check('stop, loaded: it waits for the server process itself to end after bootout, not longer', () => {
    // A stand-in server that ends 1.5 s after the stop begins: started through a shell that ends at once, so the
    // system reaps it when it ends (a child of this test would stay a zombie that kill -0 still finds).
    const pid = spawnSync('sh', ['-c', '(sleep 1.5) >/dev/null 2>&1 & echo $!'], { encoding: 'utf8' }).stdout.trim()
    setup('loaded')
    const r = run('service_stop', { FAKE_PID: pid })
    assert.equal(r.status, 0, r.err)
    assert.deepEqual(made(), ['print', 'bootout', 'disable'])
    assert.ok(r.ms >= 1_000, `waited for the process (${r.ms} ms)`)
    assert.ok(r.ms < 10_000, `and no longer than it lived (${r.ms} ms)`)
  })

  await check('stop, loaded, the process already gone: no wait', () => {
    const gone = spawnSync(process.execPath, ['-e', '0']).pid!
    setup('loaded')
    const r = run('service_stop', { FAKE_PID: String(gone) })
    assert.equal(r.status, 0, r.err)
    assert.ok(r.ms < 2_000, `${r.ms} ms`)
  })

  await check('start, not loaded: one bootstrap', () => {
    setup(null)
    const r = run('launchd_start')
    assert.equal(r.status, 0, r.err + r.out)
    assert.deepEqual(made(), ['enable', 'print', 'bootstrap'])
    assert.ok(fs.existsSync(path.join(dir, 'Library/LaunchAgents/io.github.gurmohitghuman.cubex.plist')))
  })

  await check('start, loaded: one kickstart, no retry', () => {
    setup('loaded')
    const r = run('launchd_start')
    assert.equal(r.status, 0, r.err + r.out)
    assert.deepEqual(made(), ['enable', 'print', 'kickstart'])
  })

  await check('start, still listed while macOS removes it: kickstart finds nothing, then a bootstrap starts it', () => {
    setup('exiting')
    const r = run('launchd_start')
    assert.equal(r.status, 0, r.err + r.out)
    assert.match(r.out, /after/)
    assert.deepEqual(made(), ['enable', 'print', 'kickstart', 'print', 'bootstrap'])
  })

  await check('start, bootstrap refused while macOS removes the old one: tried again until it is accepted', () => {
    setup(null, 2)
    const r = run('launchd_start')
    assert.equal(r.status, 0, r.err + r.out)
    assert.deepEqual(made(), ['enable', 'print', 'bootstrap', 'print', 'bootstrap', 'print', 'bootstrap'])
    assert.ok(r.ms < 5_000, `${r.ms} ms`)
  })

  await check('start, bootstrap always refused: gives up after about 10 s with launchctl\'s words', () => {
    setup(null, 1_000)
    const r = run('launchd_start')
    assert.equal(r.status, 1)
    assert.doesNotMatch(r.out, /after/)
    assert.match(r.err, /Bootstrap failed: 5/)
    assert.match(r.out, /macOS didn't accept the login item/)
    // Bash's SECONDS ticks on the whole second, so a 10 s deadline ends 9 to 10.5 s after it was set.
    assert.ok(r.ms >= 8_500 && r.ms < 15_000, `${r.ms} ms`)
  })
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
if (failures > 0) { console.log(`${failures} service-launchd check(s) failed`); process.exit(1) }
console.log('service-launchd: all passed')
