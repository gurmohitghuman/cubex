// `cubex stop` on a Mac (bin/cubex-service.sh, service_stop, launchd): it notes the login item's pid, boots it out,
// disables it, and waits for that process itself to end, since launchctl bootout lets go of the job while the server
// is still ending. A Cubex that isn't loaded (already stopped) stops quietly too: launchctl print fails then, which
// under the script's pipefail must not end it before bootout. Against a stand-in launchctl on PATH that notes each
// call. macOS and Linux only: the script is bash.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

if (process.platform === 'win32') {
  console.log('service-stop-launchd: skipped on Windows (bash script)')
  process.exit(0)
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'service-stop-'))
const bin = path.join(dir, 'bin')
fs.mkdirSync(bin)
const calls = path.join(dir, 'calls')
// print: the job with FAKE_PID while loaded, or fails as launchctl does for a job that isn't (113).
fs.writeFileSync(path.join(bin, 'launchctl'), `#!/bin/sh
echo "$1" >> "${calls}"
case "$1" in
  print) [ -n "\${FAKE_PID:-}" ] || exit 113; printf '\\tstate = running\\n\\tpid = %s\\n' "$FAKE_PID" ;;
esac
exit 0
`, { mode: 0o755 })

// Sources the script as bin/cubex does (set -euo pipefail) and runs service_stop, then prints "after".
function stop(env: Record<string, string> = {}) {
  const started = Date.now()
  const r = spawnSync('bash', ['-c', `set -euo pipefail
say() { echo "$@"; }
die() { echo "$@"; exit 1; }
source "$SCRIPT"
service_stop
echo after`], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SCRIPT:
    path.resolve('bin/cubex-service.sh'), CUBEX_HOME: dir, APP: '/opt/cubex', LOG: path.join(dir, 'log'),
    CUBEX_SERVICE: 'launchd', HOME: dir, ...env } })
  return { status: r.status, out: r.stdout, err: r.stderr, ms: Date.now() - started }
}
const made = () => fs.readFileSync(calls, 'utf8').trim().split('\n')

let failures = 0
async function check(label: string, fn: () => void | Promise<void>) {
  try { await fn(); console.log('ok  ', label) } catch (e) {
    failures++; console.log('FAIL', label, '\n ', (e as Error).message)
  }
}

try {
  await check('not loaded (already stopped): it still boots out and disables, and the script goes on', () => {
    fs.rmSync(calls, { force: true })
    const r = stop()
    assert.equal(r.status, 0, r.err)
    assert.match(r.out, /after/)
    assert.deepEqual(made(), ['print', 'bootout', 'disable'])
  })

  await check('loaded: it waits for the server process itself to end after bootout, not longer', () => {
    // A stand-in server that ends 1.5 s after the stop begins: started through a shell that ends at once, so the
    // system reaps it when it ends (a child of this test would stay a zombie that kill -0 still finds).
    const pid = spawnSync('sh', ['-c', '(sleep 1.5) >/dev/null 2>&1 & echo $!'], { encoding: 'utf8' }).stdout.trim()
    fs.rmSync(calls, { force: true })
    const r = stop({ FAKE_PID: pid })
    assert.equal(r.status, 0, r.err)
    assert.deepEqual(made(), ['print', 'bootout', 'disable'])
    assert.ok(r.ms >= 1_000, `waited for the process (${r.ms} ms)`)
    assert.ok(r.ms < 10_000, `and no longer than it lived (${r.ms} ms)`)
  })

  await check('loaded, the process already gone: no wait', () => {
    const gone = spawnSync(process.execPath, ['-e', '0']).pid!
    const r = stop({ FAKE_PID: String(gone) })
    assert.equal(r.status, 0, r.err)
    assert.ok(r.ms < 2_000, `${r.ms} ms`)
  })
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
if (failures > 0) { console.log(`${failures} service-stop-launchd check(s) failed`); process.exit(1) }
console.log('service-stop-launchd: all passed')
