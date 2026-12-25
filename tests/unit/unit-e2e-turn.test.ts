// Heavy test runs on one computer take turns (scripts/unit-e2e-turn.mjs): a second waits until the first ends or is
// killed and says what it waits for, several waiting go one by one, a file left behind is taken over, a wait can be
// stopped, and CI or CUBEX_HEAVY_TESTS=now never waits. Here each run is a small process of its own; the turn's file
// is this test's own, never the computer's. The unit runner takes a turn for the whole suite only.
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unit-e2e-turn-'))
const file = path.join(dir, 'turn.json')
const log = path.join(dir, 'log')
const env: NodeJS.ProcessEnv = { ...process.env, CUBEX_HEAVY_TESTS_FILE: file }
for (const k of ['CI', 'CUBEX_HEAVY_TESTS']) delete env[k]

// A run: takes the turn, notes it, holds it for `ms` (or until killed), notes the end.
const script = path.join(dir, 'run.mjs')
fs.writeFileSync(script, `import fs from 'node:fs'
import { heavyTurn } from ${JSON.stringify(pathToFileURL(path.resolve('scripts', 'unit-e2e-turn.mjs')).href)}
const [name, ms, stopAfter] = process.argv.slice(2)
let stopped = false
if (stopAfter) setTimeout(() => { stopped = true }, Number(stopAfter))
const note = what => fs.appendFileSync(${JSON.stringify(log)}, what + ' ' + name + '\\n')
const end = await heavyTurn('run ' + name, { log: line => note(line), stopped: () => stopped })
if (end) { note('begin'); await new Promise(r => setTimeout(r, Number(ms))); note('end'); end() } else note('gave up')
`)
const children: ChildProcess[] = []
const run = (name: string, ms: number, more: { stopAfter?: number; env?: Record<string, string> } = {}) => {
  const args = [script, name, String(ms), ...(more.stopAfter ? [String(more.stopAfter)] : [])]
  const child = spawn(process.execPath, args, { env: { ...env, ...more.env }, stdio: 'inherit' })
  children.push(child)
  return { child, ended: new Promise(resolve => { child.on('exit', code => resolve(code)) }) }
}
const lines = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [])
const until = async (what: string, holds: () => boolean) => {
  for (let i = 0; i < 300; i++) {
    if (holds()) return
    await new Promise(resolve => { setTimeout(resolve, 100) })
  }
  assert.fail(`never: ${what}; ${lines().join(' | ')}`)
}
const test = async (name: string, fn: () => Promise<void> | void) => {
  for (const f of [file, log]) fs.rmSync(f, { force: true })
  await fn()
  console.log(`  ok - ${name}`)
}

try {
  await test('a second run waits for the first, and says for what', async () => {
    const a = run('a', 2500)
    await until('a begins', () => lines().includes('begin a'))
    const b = run('b', 0)
    assert.deepEqual([await a.ended, await b.ended], [0, 0])
    const said = lines().find(l => l.startsWith('[turn]')) ?? ''
    assert.match(said, /^\[turn\] waiting for run a in .+, running since .+ \(CUBEX_HEAVY_TESTS=now runs .+\) b$/)
    assert.deepEqual(lines().filter(l => l !== said), ['begin a', 'end a', 'begin b', 'end b'])
    assert.ok(!fs.existsSync(file), 'nothing left')
  })

  await test('several waiting runs go one by one', async () => {
    const names = ['a', 'b', 'c', 'd']
    await Promise.all(names.map(n => run(n, 300).ended))
    const order = lines().filter(l => !l.startsWith('[turn]'))
    assert.equal(order.length, 8)
    for (let i = 0; i < 8; i += 2) assert.equal(order[i + 1], order[i].replace('begin', 'end'), order.join(', '))
  })

  await test('a run that was killed gives up its turn', async () => {
    const a = run('a', 60_000)
    await until('a begins', () => lines().includes('begin a'))
    const b = run('b', 0)
    await until('b waits', () => lines().some(l => l.startsWith('[turn]')))
    a.child.kill('SIGKILL')
    assert.equal(await b.ended, 0)
    assert.ok(lines().includes('end b'))
    assert.ok(!fs.existsSync(file))
  })

  await test('a file no longer touched, or unreadable for as long, is taken over by one of two', async () => {
    for (const text of [JSON.stringify({ pid: process.pid, what: 'old', where: '/' }), '', '{']) {
      fs.rmSync(log, { force: true })
      fs.writeFileSync(file, text)
      const old = new Date(Date.now() - 120_000)
      fs.utimesSync(file, old, old)
      await Promise.all([run('a', 300).ended, run('b', 300).ended])
      const order = lines().filter(l => !l.startsWith('[turn]'))
      assert.equal(order.length, 4, order.join(', '))
      assert.equal(order[1], order[0].replace('begin', 'end'), order.join(', '))
    }
  })

  await test('a live run\'s file is never taken', async () => {
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, what: 'this', where: '/' }))
    const b = run('b', 0, { stopAfter: 1500 })
    assert.equal(await b.ended, 0)
    assert.ok(lines().includes('gave up b'), lines().join(' | '))
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).what, 'this')
  })

  await test('CI and CUBEX_HEAVY_TESTS=now never wait, nor a computer where the file can\'t be written', async () => {
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, what: 'this', where: '/' }))
    // A file where its folder should be.
    const nowhere = { CUBEX_HEAVY_TESTS_FILE: path.join(script, 'turn.json') }
    for (const more of [{ CI: 'true' }, { CUBEX_HEAVY_TESTS: 'now' }, nowhere]) {
      fs.rmSync(log, { force: true })
      assert.equal(await run('b', 0, { env: more }).ended, 0)
      assert.ok(lines().includes('begin b'), JSON.stringify(more))
    }
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).what, 'this')
  })

  // The unit runner on a scratch copy of the repository's layout, tsx found through NODE_PATH.
  const repo = path.join(dir, 'repo')
  for (const d of ['scripts', 'tests/unit']) fs.mkdirSync(path.join(repo, d), { recursive: true })
  for (const f of fs.readdirSync('scripts').filter(name => /^unit-.*\.mjs$/.test(name))) {
    fs.copyFileSync(path.join('scripts', f), path.join(repo, 'scripts', f))
  }
  fs.writeFileSync(path.join(repo, 'package.json'), '{ "type": "module" }\n')
  const write = (n: number) => fs.writeFileSync(path.join(repo, 'tests', 'unit', `t${n}.test.ts`), '')
  const runner = (...names: string[]) => {
    const inherited: NodeJS.ProcessEnv = { ...env, NODE_PATH: path.resolve('node_modules') }
    delete inherited.UNIT_SHARD
    return spawnSync(process.execPath, [path.join(repo, 'scripts', 'unit-tests.mjs'), ...names],
      { cwd: repo, encoding: 'utf8', env: inherited, timeout: 3000, killSignal: 'SIGKILL' })
  }
  await test('the unit runner waits with 100 files or more, not with a few', () => {
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, what: 'npm run e2e:all', where: '/there' }))
    for (let n = 1; n <= 100; n++) write(n)
    const whole = runner()
    assert.match(whole.stdout, /\[turn\] waiting for npm run e2e:all in \/there/)
    assert.doesNotMatch(whole.stdout, /^\[1\//m)
    const named = runner('t100')
    assert.equal(named.status, 0, named.stderr)
    assert.doesNotMatch(named.stdout, /\[turn\]/)
  })
} finally {
  for (const child of children) if (child.exitCode === null) child.kill('SIGKILL')
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
const parallel = fs.readFileSync(path.join('scripts', 'e2e-parallel.mjs'), 'utf8')
const [turn, build] = ['await heavyTurn(', "if (!args.includes('--no-build'))"].map(s => parallel.indexOf(s))
assert.ok(turn > 0 && turn < build, 'e2e:all takes its turn before it builds')
console.log('unit-e2e-turn: all passed')
