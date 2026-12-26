// scripts/unit-faults.mjs tells whether tests catch deliberate faults: one caught, one missed and one that shows
// nothing (it doesn't compile, a module isn't found, a test was killed) are told apart, whatever a passing test prints;
// a fault in the unit runner itself is judged by the runner as it was; a leftover UNIT_SHARD, a retry or work going on
// in the checkout change no answer. The checkout is never changed, nor its node_modules, a link in each copy;
// uncommitted and new files are in the copies, ignored ones aren't. A list that can't be right is refused, FAULTS_JOBS
// is kept to, tests that fail without a fault stop everything, and nothing is left behind, also after a signal or when
// nobody reads what it prints. It runs on a scratch repository with the runner's own scripts, finding tsx in this
// checkout through NODE_PATH.
// Over 200 lines: one scratch repository and its tests, tried in every way; split, each part would build it again.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'unit-faults-'))
const repo = path.join(base, 'repo')
for (const dir of ['scripts', 'tests/unit', 'node_modules/dep']) fs.mkdirSync(path.join(repo, dir), { recursive: true })
for (const f of fs.readdirSync('scripts').filter(name => /^unit-.*\.mjs$/.test(name))) {
  fs.copyFileSync(path.join('scripts', f), path.join(repo, 'scripts', f))
}
const put = (file: string, text: string) => fs.writeFileSync(path.join(repo, file), text)
const read = (file: string) => fs.readFileSync(path.join(repo, file), 'utf8')
put('package.json', '{ "type": "module" }\n')
put('.gitignore', 'secret.txt\nnode_modules/\n')
put('secret.txt', 'not copied')
put('node_modules/dep/package.json', '{ "name": "dep", "type": "module", "exports": "./index.mjs" }\n')
put('node_modules/dep/index.mjs', 'export const five = 5;\n')
put('add.mjs', 'export const add = (a, b) => a + b;\n')
fs.writeFileSync(path.join(base, 'outside.mjs'), 'export const add = (a, b) => a + b;\n')
execFileSync('git', ['init', '-q'], { cwd: repo })
execFileSync('git', ['add', '-A'], { cwd: repo })
// Changed since, and new: both are what is tested.
const ADD = '// Adds.\nexport const add = (a, b) => a + b;\nexport const unused = 1;\nexport const wait = 0;\n'
put('add.mjs', ADD)
// Its start and end go to a log outside the copies, with its process id and folder. When it passes, it prints what
// errors look like.
const log = path.join(base, 'log')
const TEST = `import assert from 'node:assert/strict'
import fs from 'node:fs'
import { five } from 'dep'
import { add, unused, wait } from '../../add.mjs'
fs.appendFileSync(process.env.FAULTS_LOG, 'start ' + process.pid + ' ' + process.cwd() + '\\n')
await new Promise(r => setTimeout(r, 150 + wait))
fs.appendFileSync(process.env.FAULTS_LOG, 'end ' + process.pid + '\\n')
console.log('ok   refused: SyntaxError: not a formula')
console.log("Error: Cannot find module './none.mjs'")
assert.equal(add(2, 3), five)
assert.notEqual(unused, '$&')
assert.ok(!fs.existsSync('secret.txt'), 'an ignored file was copied')
`
put('tests/unit/add.test.ts', TEST)
// Fails on its first try only, when add.mjs says so: a retry would hide that.
put('tests/unit/once.test.ts', `import fs from 'node:fs'
import { unused } from '../../add.mjs'
if (unused === 'once' && !fs.existsSync(process.env.FAULTS_LOG + '-once')) {
  fs.writeFileSync(process.env.FAULTS_LOG + '-once', '')
  throw new Error('the first try')
}
`)
// Killed, as when memory runs out; or its runner is, the process above tsx.
put('tests/unit/killed.test.ts', `import { execFileSync } from 'node:child_process'
import { unused } from '../../add.mjs'
if (unused === 'killed') process.kill(process.pid, 'SIGKILL')
if (unused === 'alone') {
  process.kill(Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(process.ppid)], { encoding: 'utf8' })), 'SIGKILL')
}
`)
put('tests/unit/runner.test.ts', `import assert from 'node:assert/strict'
import fs from 'node:fs'
assert.match(fs.readFileSync('scripts/unit-tests.mjs', 'utf8'), /exitCode = 1;/)
`)
const lines = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [])
const folders = new Set<string>()
function begin(faults: unknown, names: string[], more: Record<string, string> = {}) {
  put('faults.json', typeof faults === 'string' ? faults : JSON.stringify(faults))
  for (const f of [log, `${log}-once`]) fs.rmSync(f, { force: true })
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_PATH: path.resolve('node_modules'), FAULTS_LOG: log }
  for (const k of ['UNIT_SHARD', 'UNIT_JOBS', 'UNIT_FILE_RETRIES', 'FAULTS_JOBS']) delete env[k]
  const child = spawn(process.execPath, ['scripts/unit-faults.mjs', 'faults.json', ...names],
    { cwd: repo, env: { ...env, ...more }, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', part => { out += part })
  const limit = setTimeout(() => child.kill('SIGKILL'), 120_000)
  return { child, ended: new Promise<{ status: number | null; out: string }>(resolve => {
    child.on('close', status => {
      clearTimeout(limit)
      // The folder each copy it ran was in, gone with it.
      for (const l of lines()) if (l.startsWith('start')) folders.add(path.dirname(l.split(' ').slice(2).join(' ')))
      resolve({ status, out })
    })
  }) }
}
const run = (faults: unknown, names: string[], more?: Record<string, string>) => begin(faults, names, more).ended
const until = async (what: string, holds: () => boolean) => {
  for (const end = Date.now() + 60_000; !holds(); await new Promise(r => setTimeout(r, 20))) {
    assert.ok(Date.now() < end, `never: ${what}`)
  }
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const pids = () => lines().filter(l => l.startsWith('start ')).map(l => Number(l.split(' ')[1]))

const fault = (name: string, find: string, replace: string, file = 'add.mjs') => ({ name, file, find, replace })
const wrong = fault('it subtracts', 'a + b', 'a - b')
const never = fault('never ends', 'wait = 0', 'wait = 1e8')

try {
  // What each fault is told to be. The one with "$&" is put in as written, and the test looks for it.
  let r = await run([wrong, fault('an unused number', 'unused = 1', 'unused = 2'),
    fault('half a line', 'a + b;', 'a + ;'), fault('as written', 'unused = 1', "unused = '$&'"),
    fault('no such module', '// Adds.', "import './none.mjs';"),
    fault('in a package.json', '"module"', '"module', 'package.json')], ['add'])
  assert.equal(r.status, 1, r.out)
  assert.match(r.out, /^\[ok\] the tests pass without a fault$/m)
  assert.match(r.out, /^\[caught\] it subtracts: AssertionError/m)
  assert.match(r.out, /^\[MISSED\] an unused number$/m)
  assert.match(r.out, /^\[BROKEN\] half a line: Unexpected ";"$/m)
  assert.match(r.out, /^\[caught\] as written: AssertionError/m)
  assert.match(r.out, /^\[BROKEN\] no such module: .*Cannot find module/m)
  assert.match(r.out, /^\[BROKEN\] in a package\.json: /m)
  assert.match(r.out, /^\[done\] 2 of 6 faults caught \(\d+s\)$/m)
  assert.equal(read('add.mjs'), ADD, 'the checkout was changed')
  assert.equal(read('node_modules/dep/index.mjs'), 'export const five = 5;\n', 'its packages were changed')

  // Judged by the runner as it was, on every file named, once each.
  r = await run([fault('the runner always passes', 'process.exitCode = 1;', 'process.exitCode = 0;',
    'scripts/unit-tests.mjs')], ['runner'])
  assert.deepEqual([r.status, /^\[caught\] the runner always passes: /m.test(r.out)], [0, true], r.out)
  r = await run([wrong], ['add'], { UNIT_SHARD: '2/2' })
  assert.deepEqual([r.status, /^\[done\] 1 of 1 faults caught/m.test(r.out)], [0, true], r.out)
  r = await run([fault('fails once', 'unused = 1', "unused = 'once'")], ['once'])
  assert.deepEqual([r.status, /^\[caught\] fails once: Error: the first try$/m.test(r.out)], [0, true], r.out)

  if (process.platform === 'win32') console.log('  skip - a killed test: Windows gives it the exit code of any other')
  else {
    r = await run([fault('its test is killed', 'unused = 1', "unused = 'killed'"),
      fault('its runner is killed', 'unused = 1', "unused = 'alone'")], ['killed'])
    assert.match(r.out, /^\[BROKEN\] its test is killed: a test was killed: .*killed\.test\.ts failed \(exit 137\)$/m)
    assert.match(r.out, /^\[BROKEN\] its runner is killed: the tests were stopped \(killed\)$/m)
    assert.match(r.out, /^\[done\] 0 of 2 faults caught/m)
    r = await run([fault('one killed, one fails', 'a + b;\nexport const unused = 1',
      "a - b;\nexport const unused = 'killed'")], ['killed', 'add'])
    assert.match(r.out, /^\[caught\] one killed, one fails: AssertionError/m)
  }

  // Refused before anything runs.
  for (const [faults, says] of [
    [[{ ...wrong, find: 'a * b' }], /"find" is in add\.mjs 0 times, not once/],
    [[{ ...wrong, find: 'export const' }], /"find" is in add\.mjs 3 times, not once/],
    [[{ ...wrong, replace: wrong.find }], /"replace" is the same as "find"/],
    [[{ ...wrong, file: 'none.mjs' }], /none\.mjs is not a file of this checkout/],
    [[{ ...wrong, file: '../outside.mjs' }], /outside\.mjs is not a file of this checkout/],
    [[fault('in a package', 'five = 5', 'five = 6', 'node_modules/dep/index.mjs')], /git ignores it/],
    [[fault('ignored', 'not', 'now', 'secret.txt')], /git ignores it/],
    [[{ name: 'x', file: 'add.mjs', find: 'a' }], /needs name, file, find and replace/],
    [[], /must be a list of faults/], ['{', /faults\.json: /],
  ] as const) {
    r = await run(faults, ['add'])
    assert.equal(r.status, 2, r.out)
    assert.match(r.out, says)
    assert.deepEqual(lines(), [], 'nothing ran')
  }
  assert.equal((await run([wrong], [])).status, 2, 'no test named')
  for (const jobs of ['0', 'two', '1.5']) {
    r = await run([wrong], ['add'], { FAULTS_JOBS: jobs })
    assert.deepEqual([r.status, /FAULTS_JOBS must be a number/.test(r.out)], [2, true], r.out)
  }

  // One at a time; and what is changed in the checkout meanwhile changes nothing here: each fault, which these tests
  // don't notice, would look caught.
  const missed = fault('an unused number', 'unused = 1', 'unused = 2')
  const slow = begin([missed, missed], ['add'], { FAULTS_JOBS: '1' })
  await until('the first begins', () => lines().some(l => l.startsWith('start')))
  put('add.mjs', ADD.replace('a + b', 'b + a + 1'))
  put('tests/unit/add.test.ts', "throw new Error('half written')\n")
  r = await slow.ended
  put('add.mjs', ADD)
  put('tests/unit/add.test.ts', TEST)
  assert.equal(r.out.match(/^\[MISSED\] an unused number$/gm)?.length, 2, r.out)
  assert.deepEqual(lines().map(l => l.split(' ')[0]), ['start', 'end', 'start', 'end', 'start', 'end'])

  // A test that fails by itself shows nothing about a fault: no more begin, and the ones going are stopped.
  put('add.mjs', ADD.replace('a + b', 'a * b'))
  const bad = { ...wrong, find: 'a * b' }
  r = await run([never, bad, bad], ['add'], { FAULTS_JOBS: '2' })
  assert.equal(r.status, 1)
  assert.match(r.out, /the tests fail without any fault/)
  assert.doesNotMatch(r.out, /\[caught\]/)
  assert.ok(pids().length <= 2, `${pids().length} began: none after the one without a fault failed`)
  await until('the other is stopped', () => !pids().some(alive))
  put('add.mjs', ADD)

  // Nobody reads what it prints any more (`| head -1`), or a signal: every test it started ends, and its folder goes.
  // Windows ends the tool itself at once on a signal.
  const unread = begin([never], ['add'])
  unread.child.stdout.destroy()
  assert.equal((await unread.ended).status, 1)
  await until('its tests are stopped, unread', () => !pids().some(alive))
  if (process.platform === 'win32') console.log('  skip - a signal to the tool')
  else {
    const stopped = begin([never], ['add'])
    await until('both begin', () => pids().length === 2)
    stopped.child.kill('SIGTERM')
    assert.equal((await stopped.ended).status, 130)
    await until('its tests are stopped', () => !pids().some(alive))
  }
  assert.ok(folders.size >= 4 && [...folders].every(f => path.basename(f).startsWith('cubex-faults-')))
  assert.deepEqual([...folders].filter(f => fs.existsSync(f)), [], 'copies left behind')
} finally {
  for (const pid of pids()) if (alive(pid)) process.kill(pid, 'SIGKILL')
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
console.log('unit-faults: all assertions passed')
