// scripts/unit-faults.mjs tells whether tests catch deliberate faults: one caught, one missed and one that doesn't
// compile are told apart, the checkout itself is never changed, uncommitted and new files are in the copies, a "find"
// that isn't there exactly once is refused, tests that fail without a fault stop it, and nothing is left behind. It
// runs on a scratch repository with the runner's own scripts, finding tsx in this checkout through NODE_PATH.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'unit-faults-'))
const repo = path.join(base, 'repo')
for (const dir of ['scripts', 'tests/unit']) fs.mkdirSync(path.join(repo, dir), { recursive: true })
const copies = () => fs.readdirSync(os.tmpdir()).filter(f => f.startsWith('cubex-faults-'))
const others = copies()
for (const f of fs.readdirSync('scripts').filter(name => /^unit-.*\.mjs$/.test(name))) {
  fs.copyFileSync(path.join('scripts', f), path.join(repo, 'scripts', f))
}
const put = (file: string, text: string) => fs.writeFileSync(path.join(repo, file), text)
put('package.json', '{ "type": "module" }\n')
put('.gitignore', 'secret.txt\n')
put('secret.txt', 'not copied')
put('add.mjs', 'export const add = (a, b) => a + b;\n')
execFileSync('git', ['init', '-q'], { cwd: repo })
execFileSync('git', ['add', '-A'], { cwd: repo })
// Changed since, and new: both are what is tested.
put('add.mjs', '// Adds.\nexport const add = (a, b) => a + b;\nexport const unused = 1;\n')
put('tests/unit/add.test.ts', `import assert from 'node:assert/strict'
import fs from 'node:fs'
import { add } from '../../add.mjs'
assert.equal(add(2, 3), 5)
assert.ok(!fs.existsSync('secret.txt'), 'an ignored file was copied')
`)
const run = (faults: unknown, ...names: string[]) => {
  put('faults.json', typeof faults === 'string' ? faults : JSON.stringify(faults))
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_PATH: path.resolve('node_modules') }
  for (const k of ['UNIT_SHARD', 'UNIT_JOBS', 'FAULTS_JOBS']) delete env[k]
  const r = spawnSync(process.execPath, ['scripts/unit-faults.mjs', 'faults.json', ...names],
    { cwd: repo, encoding: 'utf8', env, timeout: 120_000, killSignal: 'SIGKILL' })
  return { status: r.status, out: r.stdout + r.stderr }
}
const wrong = { name: 'it subtracts', file: 'add.mjs', find: 'a + b', replace: 'a - b' }
const harmless = { name: 'an unused number', file: 'add.mjs', find: 'unused = 1', replace: 'unused = 2' }
const broken = { name: 'half a line', file: 'add.mjs', find: 'a + b;', replace: 'a + ;' }

try {
  const before = fs.readFileSync(path.join(repo, 'add.mjs'), 'utf8')
  let r = run([wrong, harmless, broken], 'add')
  assert.equal(r.status, 1, r.out)
  assert.match(r.out, /^\[ok\] the tests pass without a fault$/m)
  assert.match(r.out, /^\[caught\] it subtracts: .*AssertionError/m)
  assert.match(r.out, /^\[MISSED\] an unused number$/m)
  assert.match(r.out, /^\[BROKEN\] half a line: /m)
  assert.match(r.out, /^\[done\] 1 of 3 faults caught \(\d+s\)$/m)
  assert.equal(fs.readFileSync(path.join(repo, 'add.mjs'), 'utf8'), before, 'the checkout was changed')

  r = run([wrong], 'add')
  assert.equal(r.status, 0, r.out)
  assert.match(r.out, /^\[done\] 1 of 1 faults caught/m)

  // Refused before anything runs.
  for (const [faults, says] of [
    [[{ ...wrong, find: 'a * b' }], /"find" is in add\.mjs 0 times, not once/],
    [[{ ...wrong, find: 'export const' }], /"find" is in add\.mjs 2 times, not once/],
    [[{ ...wrong, file: 'none.mjs' }], /there is no none\.mjs/],
    [[{ ...wrong, file: '../../outside' }], /there is no/],
    [[{ name: 'x', file: 'add.mjs', find: 'a' }], /needs name, file, find and replace/],
    [[], /must be a list of faults/], ['{', /faults\.json: /],
  ] as const) {
    r = run(faults, 'add')
    assert.equal(r.status, 2, r.out)
    assert.match(r.out, says)
  }
  assert.equal(run([wrong]).status, 2, 'no test named')

  // A test that fails by itself shows nothing about a fault.
  put('add.mjs', before.replace('a + b', 'a * b'))
  r = run([{ ...wrong, find: 'a * b' }], 'add')
  assert.equal(r.status, 1)
  assert.match(r.out, /the tests fail without any fault/)
  assert.doesNotMatch(r.out, /\[caught\]/)
  assert.deepEqual(copies().filter(f => !others.includes(f)), [], 'copies left behind')
} finally {
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
console.log('unit-faults: all assertions passed')
