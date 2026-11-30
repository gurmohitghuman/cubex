// For self-update.test.ts and self-update-run.test.ts: a folder laid out like an install (CUBEX_TEST_HOME:
// app/.cubex-version, .cubex-home, the updater scripts in app/bin), set before any server module loads, as a static
// import runs first; then small helpers on it and the check runner.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }
export const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cubex-self-update-'))
process.env.CUBEX_TEST_HOME = home
delete process.env.INVOCATION_ID // a CI runner's own systemd unit: the real start here is the detached one
fs.mkdirSync(path.join(home, 'app', 'bin'), { recursive: true })
for (const f of ['cubex-update-run.sh', 'cubex-update-run.ps1']) {
  fs.copyFileSync(path.resolve('bin', f), path.join(home, 'app', 'bin', f))
}

export const put = (name: string, text: string) => fs.writeFileSync(path.join(home, name), text)
export const gone = (name: string) => fs.rmSync(path.join(home, name), { force: true, recursive: true })
export const has = (name: string) => fs.existsSync(path.join(home, name))
export const status = () => JSON.parse(fs.readFileSync(path.join(home, 'update-status.json'), 'utf8'))
export const installed = (on: boolean) => (on ? put('.cubex-home', '') : gone('.cubex-home'))
export const script = path.join(home, process.platform === 'win32' ? 'cubex-update-run.ps1' : 'cubex-update-run.sh')
put('app/.cubex-version', 'v0.8.46 abc1234\n')
installed(true)
export const fresh = () =>
  ['update.lock', 'update-status.json', 'update.log', path.basename(script), '.install-lock'].forEach(gone)
// A pid that was alive and isn't any more.
export const deadPid = () => spawnSync(process.execPath, ['-e', '0']).pid!
// A stand-in for the installer's `cubex update`: prints what it was asked, then exits with `code`.
export function standInCli(code: number, extra = ''): void {
  put('app/bin/cubex', `#!/bin/sh\necho "update $1"\n${extra}exit ${code}\n`)
  fs.chmodSync(path.join(home, 'app/bin/cubex'), 0o755)
}

export async function until(what: () => boolean, ms = 15_000): Promise<boolean> {
  for (const end = Date.now() + ms; !what() && Date.now() < end;) await new Promise(r => setTimeout(r, 50))
  return what()
}

let failures = 0
export async function ok(label: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); console.log('ok  ', label) }
  catch (e) { failures++; console.log('FAIL', label, '\n ', (e as Error).stack) }
}
export function finish(name: string): never {
  fs.rmSync(home, { recursive: true, force: true })
  if (failures > 0) { console.log(`${failures} ${name} check(s) failed`); process.exit(1) }
  console.log(`${name}: all passed`)
  process.exit(0)
}
