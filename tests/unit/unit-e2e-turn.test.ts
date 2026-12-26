// Heavy test runs on one computer take turns (scripts/unit-e2e-turn.mjs): a second waits until the first ends or is
// killed and says what it waits for, several waiting go one by one, a file left behind is taken over, a run that keeps
// touching its file never loses it, a wait can be stopped, and nothing ever waits on CI, with CUBEX_HEAVY_TESTS=now, or
// for a file that can't be read, moved or written. Here each run is a small process of its own; the turn's file is each
// case's own, never the computer's, and the waits are shorter. The unit runner takes a turn for the whole suite only.
// The cases mostly wait, so they run side by side, each in its own folder.
// Over 200 lines: one kind of run and the cases over it.
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unit-e2e-turn-'))
const inherited: NodeJS.ProcessEnv = { ...process.env }
for (const k of ['CI', 'CUBEX_HEAVY_TESTS']) delete inherited[k]

// A run: takes the turn, notes it, holds it for `ms` (or until killed; 'told': until its case says so), notes the end.
const script = path.join(dir, 'run.mjs')
fs.writeFileSync(script, `import fs from 'node:fs'
import { heavyTurn } from ${JSON.stringify(pathToFileURL(path.resolve('scripts', 'unit-e2e-turn.mjs')).href)}
const [name, ms, stopAfter, beatMs] = process.argv.slice(2).map(a => a === '-' ? '' : a)
const sleep = ms => new Promise(r => setTimeout(r, ms))
let stopped = false
if (stopAfter) setTimeout(() => { stopped = true }, Number(stopAfter))
const note = what => fs.appendFileSync(process.env.TURN_LOG, what + ' ' + name + '\\n')
const end = await heavyTurn('run ' + name, { log: line => note(line), stopped: () => stopped, times: {
  beatMs: Number(beatMs || 200), lookMs: 100, looks: 20 } })
if (end) {
  note('begin')
  if (ms === 'told') while (!fs.existsSync(process.env.TURN_LOG + '-told')) await sleep(20)
  else await sleep(Number(ms))
  note('end'); end()
} else note('gave up')
`)
const children: ChildProcess[] = []
// A case's folder: the turn's file and the runs' notes in it.
function place() {
  const at = fs.mkdtempSync(path.join(dir, 'case-'))
  const file = path.join(at, 'turn.json')
  const log = path.join(at, 'log')
  const env: NodeJS.ProcessEnv = { ...inherited, CUBEX_HEAVY_TESTS_FILE: file, TURN_LOG: log }
  const run = (name: string, ms: number | 'told',
    more: { stopAfter?: number; beatMs?: number; env?: Record<string, string> } = {}) => {
    const args = [script, name, String(ms), String(more.stopAfter ?? '-'), String(more.beatMs ?? '-')]
    const child = spawn(process.execPath, args, { env: { ...env, ...more.env }, stdio: 'inherit' })
    children.push(child)
    return { child, ended: new Promise(resolve => { child.on('exit', code => resolve(code)) }) }
  }
  const tell = () => fs.writeFileSync(`${log}-told`, '')
  const lines = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [])
  const until = async (what: string, holds: () => boolean) => {
    for (const end = Date.now() + 30_000; Date.now() < end;) {
      if (holds()) return
      await new Promise(resolve => { setTimeout(resolve, 20) })
    }
    assert.fail(`never: ${what}; ${lines().join(' | ')}`)
  }
  return { at, file, log, env, run, tell, lines, until }
}
const cases: Promise<void>[] = []
const test = (name: string, fn: (p: ReturnType<typeof place>) => Promise<void>) => {
  cases.push(fn(place()).then(() => console.log(`  ok - ${name}`), err => {
    console.error(`  FAIL - ${name}:`, err)
    throw err
  }))
}

try {
  test('a second run waits for the first, and says for what', async ({ file, run, tell, lines, until }) => {
    const a = run('a', 'told')
    await until('a begins', () => lines().includes('begin a'))
    const b = run('b', 0)
    await until('b waits', () => lines().some(l => l.startsWith('[turn]')))
    tell()
    assert.deepEqual([await a.ended, await b.ended], [0, 0])
    const said = lines().find(l => l.startsWith('[turn]')) ?? ''
    assert.match(said, /^\[turn\] waiting for run a in .+, running since .+ \(CUBEX_HEAVY_TESTS=now runs .+\) b$/)
    assert.deepEqual(lines().filter(l => l !== said), ['begin a', 'end a', 'begin b', 'end b'])
    assert.ok(!fs.existsSync(file), 'nothing left')
  })

  test('several waiting runs go one by one', async ({ run, lines }) => {
    const names = ['a', 'b', 'c', 'd']
    await Promise.all(names.map(n => run(n, 300).ended))
    const order = lines().filter(l => !l.startsWith('[turn]'))
    assert.equal(order.length, 8)
    for (let i = 0; i < 8; i += 2) assert.equal(order[i + 1], order[i].replace('begin', 'end'), order.join(', '))
  })

  test('a run that was killed gives up its turn', async ({ file, run, lines, until }) => {
    const a = run('a', 60_000)
    await until('a begins', () => lines().includes('begin a'))
    const b = run('b', 0)
    await until('b waits', () => lines().some(l => l.startsWith('[turn]')))
    a.child.kill('SIGKILL')
    assert.equal(await b.ended, 0)
    assert.ok(lines().includes('end b'))
    assert.ok(!fs.existsSync(file))
  })

  // This test's process is running, as an id that went to another program would be.
  for (const text of [JSON.stringify({ pid: process.pid, what: 'old', where: '/' }), '', '{"pid":0}']) {
    test(`a file nobody touches, or unreadable (${text || 'empty'}), is taken over by one of two`,
      async ({ at, file, run, lines }) => {
        fs.writeFileSync(file, text)
        await Promise.all([run('a', 300).ended, run('b', 300).ended])
        const order = lines().filter(l => !l.startsWith('[turn]'))
        assert.equal(order.length, 4, order.join(', '))
        assert.equal(order[1], order[0].replace('begin', 'end'), order.join(', '))
        assert.ok(lines().some(l => l.startsWith('[turn] waiting for')), `${text}: taken without watching it`)
        assert.deepEqual(fs.readdirSync(at).filter(f => f.startsWith('turn')), [], 'nothing left')
      })
  }

  test('a run holding its turn far longer than that keeps it, however old its file looks', async (
    { file, run, lines, until }) => {
    const a = run('a', 6000, { beatMs: 1000 })
    await until('a begins', () => lines().includes('begin a'))
    const b = run('b', 0)
    await until('b waits', () => lines().some(l => l.startsWith('[turn] waiting for run a')))
    // As after a sleep: hours old when b looks, before its own run touches it again.
    const old = new Date(Date.now() - 7_200_000)
    fs.utimesSync(file, old, old)
    assert.deepEqual([await a.ended, await b.ended], [0, 0])
    assert.deepEqual(lines().filter(l => !l.startsWith('[turn]')), ['begin a', 'end a', 'begin b', 'end b'])
  })

  test('a live run\'s file is never taken', async ({ file, run, lines }) => {
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, what: 'this', where: '/' }))
    const b = run('b', 0, { stopAfter: 1500 })
    assert.equal(await b.ended, 0)
    assert.ok(lines().includes('gave up b'), lines().join(' | '))
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).what, 'this')
  })

  test('CI and CUBEX_HEAVY_TESTS=now never wait, nor a computer where the file can\'t be written', async (
    { at, file, log, run, lines }) => {
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, what: 'this', where: '/' }))
    // A file where its folder should be.
    const nowhere = { CUBEX_HEAVY_TESTS_FILE: path.join(script, 'turn.json') }
    const folder = { CUBEX_HEAVY_TESTS_FILE: path.join(at, 'a-folder') }
    fs.mkdirSync(folder.CUBEX_HEAVY_TESTS_FILE)
    for (const more of [{ CI: 'true' }, { CUBEX_HEAVY_TESTS: 'now' }, nowhere, folder]) {
      fs.rmSync(log, { force: true })
      assert.equal(await run('b', 0, { env: more }).ended, 0)
      assert.ok(lines().includes('begin b'), JSON.stringify(more))
    }
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).what, 'this')
  })

  // Root may move anything, and Windows has no such permission.
  if (process.platform === 'win32' || process.getuid?.() === 0) console.log('  skip - a left file that can\'t be moved')
  else test('a left file that can\'t be moved: said once, and the run goes ahead', async ({ run, lines }) => {
    const shut = path.join(dir, 'shut')
    fs.mkdirSync(shut)
    const gone = spawnSync(process.execPath, ['-e', ''])
    fs.writeFileSync(path.join(shut, 'turn.json'), JSON.stringify({ pid: gone.pid, what: 'killed', where: '/' }))
    fs.chmodSync(shut, 0o555)
    const b = run('b', 0, { env: { CUBEX_HEAVY_TESTS_FILE: path.join(shut, 'turn.json') } })
    const late = new Promise(resolve => { setTimeout(() => resolve('still waiting'), 15_000).unref() })
    const how = await Promise.race([b.ended, late])
    fs.chmodSync(shut, 0o755)
    assert.equal(how, 0)
    assert.match(lines()[0], /^\[turn\] can't use .+ \(EACCES\): not waiting for other heavy test runs b$/)
    assert.deepEqual(lines().slice(1), ['begin b', 'end b'])
  })

  // The unit runner on a scratch copy of the repository's layout, tsx found through NODE_PATH.
  const repo = path.join(dir, 'repo')
  for (const d of ['scripts', 'tests/unit']) fs.mkdirSync(path.join(repo, d), { recursive: true })
  for (const f of fs.readdirSync('scripts').filter(name => /^unit-.*\.mjs$/.test(name))) {
    fs.copyFileSync(path.join('scripts', f), path.join(repo, 'scripts', f))
  }
  fs.writeFileSync(path.join(repo, 'package.json'), '{ "type": "module" }\n')
  const write = (n: number) => fs.writeFileSync(path.join(repo, 'tests', 'unit', `t${n}.test.ts`), '')
  const temp = path.join(dir, 'temp')
  fs.mkdirSync(temp)
  const runner = (env: NodeJS.ProcessEnv, more: Record<string, string>, ...names: string[]) => {
    const its: NodeJS.ProcessEnv = { ...env, NODE_PATH: path.resolve('node_modules'), ...more }
    delete its.UNIT_SHARD
    const child = spawn(process.execPath, [path.join(repo, 'scripts', 'unit-tests.mjs'), ...names],
      { cwd: repo, env: its, stdio: ['ignore', 'pipe', 'inherit'] })
    children.push(child)
    const it = { child, out: '', ended: new Promise(resolve => { child.on('close', code => resolve(code)) }) }
    child.stdout.on('data', part => { it.out += part })
    return it
  }
  test('the unit runner waits with 100 files or more, not with a few, and a signal ends the wait', async (
    { file, env, until }) => {
    const other = { pid: process.pid, what: 'npm run e2e:all', where: '/there', since: 'noon' }
    fs.writeFileSync(file, JSON.stringify(other))
    for (let n = 1; n <= 100; n++) write(n)
    // A temp folder of its own, to look into after. Not for one that runs a test: tsx's socket path would be too long.
    const whole = runner(env, { TMPDIR: temp, TEMP: temp, TMP: temp })
    await until('it waits', () => whole.out.includes('[turn] waiting for npm run e2e:all in /there, running since'))
    const named = runner(env, {}, 't100')
    assert.equal(await named.ended, 0)
    assert.doesNotMatch(named.out, /\[turn\]/)
    assert.doesNotMatch(whole.out, /^\[1\//m, 'started none')
    whole.child.kill('SIGTERM')
    const how = await whole.ended
    // Windows ends the process at once, whatever it would do.
    if (process.platform !== 'win32') {
      assert.equal(how, 130)
      assert.deepEqual(fs.readdirSync(temp).filter(f => f.startsWith('cubex-unit-')), [], 'its temp folder is gone')
    }
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), other, 'the turn is still the other run\'s')
  })
  // Every case ends before the test does, each failed one named above.
  const failed = (await Promise.allSettled(cases)).filter(c => c.status === 'rejected')
  assert.equal(failed.length, 0, `${failed.length} of ${cases.length} cases failed`)
} finally {
  for (const child of children) if (child.exitCode === null) child.kill('SIGKILL')
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
const parallel = fs.readFileSync(path.join('scripts', 'e2e-parallel.mjs'), 'utf8')
const [turn, build] = ['await heavyTurn(', "if (!args.includes('--no-build'))"].map(s => parallel.indexOf(s))
assert.ok(turn > 0 && turn < build, 'e2e:all takes its turn before it builds')
console.log('unit-e2e-turn: all passed')
