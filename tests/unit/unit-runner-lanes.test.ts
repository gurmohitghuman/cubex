// scripts/unit-tests.mjs runs files side by side, except the ones that measure time, which run alone after them
// (scripts/unit-lanes.mjs): which files are alone, that the others really overlap and never with one of those, that
// each file's output stays in one piece and a runaway's is cut to its ends, that a file failing beside others is
// retried alone and one that can't start fails by name, that a signal stops every running file, and that UNIT_JOBS=1
// runs one at a time in order. The runner runs on a scratch copy of the
// repository's layout, finding tsx in this checkout's node_modules through NODE_PATH, as unit-runner-limit does.
// Each scratch file notes when it began and ended, read here after the run.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { aloneFiles, heldOutput, lanesFrom, MOST_LANES } from '../../scripts/unit-lanes.mjs'

async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  await fn()
  console.log(`  ok - ${name}`)
}

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'unit-runner-lanes-'))
const unit = path.join(repo, 'tests', 'unit')
const marks = path.join(repo, 'marks')
fs.mkdirSync(path.join(repo, 'scripts'))
fs.mkdirSync(unit, { recursive: true })
fs.mkdirSync(marks)
for (const f of ['unit-tests.mjs', 'unit-shards.mjs', 'unit-lanes.mjs']) {
  fs.copyFileSync(path.join('scripts', f), path.join(repo, 'scripts', f))
}
fs.writeFileSync(path.join(repo, 'package.json'), '{ "type": "module" }\n')
const write = (name: string, ...lines: string[]) => fs.writeFileSync(path.join(unit, name), `${lines.join('\n')}\n`)
// Notes its start, waits until `until` holds (at most 30 s), notes its end.
const spans = (name: string, until: string, ...more: string[]) => [
  "import fs from 'node:fs'",
  `const note = (what: string) => fs.appendFileSync(process.env.MARKS + '/log', what + ' ${name}\\n')`,
  "const log = () => fs.readFileSync(process.env.MARKS + '/log', 'utf8')",
  "note('begin')",
  `console.log('${name} 1')`,
  `for (let i = 0; i < 300 && !(${until}); i++) await new Promise(r => setTimeout(r, 100))`,
  `console.log('${name} 2')`,
  ...more,
  "note('end')",
]
// The scratch runner's settings: none of the outer run's, and no line about a start that is slow on a busy machine.
const settings = (more: Record<string, string>): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_PATH: path.resolve('node_modules'), MARKS: marks }
  for (const k of ['UNIT_SHARD', 'UNIT_JOBS', 'GITHUB_ACTIONS', 'UNIT_FILE_RETRIES', 'UNIT_FILE_TIMEOUT_S']) {
    delete env[k]
  }
  return { ...env, UNIT_SLOW_START_S: '600', ...more }
}
// Its error output goes to a file in marks, where a test file can watch for a line.
const run = (env: Record<string, string>, ...names: string[]) => {
  for (const f of ['log', 'err']) fs.rmSync(path.join(marks, f), { force: true })
  const errors = fs.openSync(path.join(marks, 'err'), 'w')
  const r = spawnSync(process.execPath, [path.join(repo, 'scripts', 'unit-tests.mjs'), ...names], {
    cwd: repo, encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL', maxBuffer: 2 ** 28,
    stdio: ['ignore', 'pipe', errors], env: settings(env),
  })
  fs.closeSync(errors)
  const file = path.join(marks, 'log')
  const log = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : []
  return { status: r.status, out: r.stdout, err: fs.readFileSync(path.join(marks, 'err'), 'utf8'), log }
}
// How often `text` is in `out`: a pattern with a long run of one letter takes minutes on output that was cut.
const times = (out: string, text: string) => out.split(text).length - 1

try {
  await test('a file is alone when it, or a helper it uses however far down, mentions a clock or asks for it', () => {
    const dir = path.join(repo, 'texts')
    fs.mkdirSync(dir)
    const put = (name: string, text: string) => fs.writeFileSync(path.join(dir, name), text)
    put('plain.test.ts', "import { x } from './plain-kit'\nsetTimeout(() => {}, 5)\n")
    put('plain-kit.ts', "import './plain.test'\nexport const x = 1\n") // a circle ends
    put('perf.test.ts', 'const t = performance.now()\n')
    put('date.test.ts', 'const t = Date.now()\n')
    put('cpu.test.ts', 'process.cpuUsage()\n')
    put('asks.test.ts', '// unit-runner: alone (one login item for the whole machine)\n')
    put('far.test.ts', "import { y } from './far-kit'\n")
    put('far-kit.ts', "export { y } from './far-kit-2.ts'\n")
    put('far-kit-2.ts', 'export const y = process.hrtime()\n')
    // A helper named as .js, in a folder, or in a template string; the server's own code isn't a helper.
    fs.mkdirSync(path.join(dir, 'kits'))
    put('kits/deep.ts', "import '../far-kit-2.js'\n")
    put('js.test.ts', "import './far-kit-2.js'\n")
    put('folder.test.ts', 'await import(`./kits/deep`)\n')
    put('../server.ts', 'Date.now()\n')
    put('server.test.ts', "import '../server'\nimport './none-such'\n")
    const together = ['plain.test.ts', 'server.test.ts']
    const files = ['perf.test.ts', 'date.test.ts', 'cpu.test.ts', 'asks.test.ts', 'far.test.ts', 'js.test.ts',
      'folder.test.ts']
    assert.deepEqual([...aloneFiles(dir, [...together, ...files])].sort(), files.sort())
    // This checkout's own: the tests built on the loop watch time the event loop, so they are alone.
    const own = fs.readdirSync(path.join('tests', 'unit')).filter(f => f.endsWith('.test.ts'))
    const alone = aloneFiles(path.join('tests', 'unit'), own)
    for (const f of ['run-clear-big.test.ts', 'hiring-summarize-big.test.ts', 'fix-encoding-cost.test.ts',
      'unit-runner-start.test.ts', 'idempotent-writes-race.test.ts']) {
      assert.ok(alone.has(f), f)
    }
    assert.ok(alone.size < own.length)
  })

  await test('UNIT_JOBS is a number from 1; unset, one per core up to MOST_LANES', () => {
    assert.equal(lanesFrom(undefined), Math.min(MOST_LANES, os.availableParallelism()))
    assert.equal(lanesFrom(''), lanesFrom(undefined))
    assert.equal(lanesFrom('1'), 1)
    assert.equal(lanesFrom('12'), 12)
    for (const bad of ['0', '-1', 'all', '1.5', '100', ' 2']) assert.throws(() => lanesFrom(bad), /UNIT_JOBS must be/)
    const r = run({ UNIT_JOBS: 'all' })
    assert.equal(r.status, 2)
    assert.match(r.err, /UNIT_JOBS must be a number from 1 to 99, not 'all'/)
  })

  // a and b each wait for the other to begin: they pass only side by side. t measures time.
  const both = "log().includes('begin a') && log().includes('begin b')"
  write('a.test.ts', ...spans('a', both, `if (!(${both})) process.exitCode = 1`))
  write('b.test.ts', ...spans('b', both, `if (!(${both})) process.exitCode = 1`))
  write('t.test.ts', ...spans('t', 'true', 'void performance.now()'))

  await test('files run side by side, the one that measures time after them, each output in one piece', () => {
    const r = run({ UNIT_JOBS: '3' })
    assert.equal(r.status, 0, r.out + r.err)
    assert.match(r.out, /^\[lanes\] 2 files, 3 at once, then 1 that measure time, one by one$/m)
    assert.deepEqual(r.log.slice(4), ['begin t', 'end t'], r.log.join(', '))
    for (const f of ['a', 'b']) {
      const piece = `^\\[ended\\] tests/unit/${f}\\.test\\.ts, after [\\d.]+ s:\\n${f} 1\\n${f} 2$`
      assert.match(r.out, new RegExp(piece, 'm'))
    }
    assert.match(r.out, /^\[1\/3\] tests\/unit\/a\.test\.ts, \d+ s in\n\[2\/3\] tests\/unit\/b\.test\.ts, \d+ s in$/m)
    assert.match(r.out, /^\[3\/3\] tests\/unit\/t\.test\.ts, \d+ s in\nt 1\nt 2$/m)
    assert.match(r.out, /^\[done\] all 3 unit tests passed/m)
  })

  await test('a file that fails beside others is retried alone; passing then, it is flaky', () => {
    // f waits for g to begin, and fails while g runs. g runs until f has ended once.
    write('f.test.ts', ...spans('f', "log().includes('begin g')", "if (!log().includes('end g')) process.exitCode = 1"))
    write('g.test.ts', ...spans('g', "log().includes('end f')"))
    const r = run({ UNIT_JOBS: '2' }, 'f.test', 'g.test')
    assert.equal(r.status, 0, r.out + r.err)
    assert.match(r.err, /f\.test\.ts failed \(exit 1\) beside others; running it once more alone later/)
    assert.match(r.err, /\[!\] tests\/unit\/f\.test\.ts failed \(exit 1\); running it once more in a fresh process/)
    assert.match(r.err, /FLAKY: 1 unit test file\(s\) passed only on a retry/)
    assert.deepEqual(r.log.slice(-2), ['begin f', 'end f'])
    for (const f of ['f', 'g']) fs.rmSync(path.join(unit, `${f}.test.ts`))
  })

  await test('one that fails both times fails the run, once in the list, its output whole', () => {
    // More than a pipe takes at once.
    write('x.test.ts', "console.log('x fails ' + 'x'.repeat(300_000) + ' whole'); process.exitCode = 1")
    write('y.test.ts', "console.log('y')")
    const r = run({ UNIT_JOBS: '2' }, 'x.test', 'y.test')
    assert.equal(r.status, 1)
    assert.equal(times(r.out, `x fails ${'x'.repeat(300_000)} whole`), 2)
    assert.match(r.err, /\[done\] 1 of 2 unit tests failed \(\d+s\):\n {2}x\.test\.ts\n/)
    fs.rmSync(path.join(unit, 'x.test.ts'))
  })

  await test('held output: whole up to 4 MB, past that its first and last 2 MB and how much is missing', () => {
    const MB = 1024 * 1024
    const held = (total: number, piece: number) => {
      const whole = Buffer.alloc(total)
      for (let i = 0; i + 4 <= total; i += 4) whole.writeUInt32LE(i, i)
      const output = heldOutput()
      for (let at = 0; at < total; at += piece) output.push(whole.subarray(at, at + piece))
      return { whole, kept: output.all() }
    }
    for (const [total, piece] of [[0, 1], [100, 7], [2 * MB, 65_536], [4 * MB - 4, 65_536], [4 * MB - 4, 1_000_000]]) {
      const { whole, kept } = held(total, piece)
      assert.ok(kept.equals(whole), `${total} bytes in pieces of ${piece}`)
    }
    // 101 bytes at a time is half a million pieces, as a loop printing short lines makes.
    for (const piece of [101, 65_536, 1_000_000, 3 * MB, 50 * MB]) {
      const { whole, kept } = held(50 * MB, piece)
      const line = /\n\[output\] ([\d.]+) MB left out here\n/.exec(kept.toString('latin1'))
      if (piece > 2 * MB) assert.ok(kept.length <= 2 * MB + piece + 100, `pieces of ${piece}: ${kept.length}`)
      else assert.ok(line && kept.length <= 4 * MB + piece + 100, `pieces of ${piece}: ${kept.length}`)
      if (line) {
        const missing = 50 * MB - (kept.length - line[0].length)
        assert.equal(line[1], (missing / 1e6).toFixed(1), `pieces of ${piece}: how much is missing`)
      }
      assert.ok(kept.subarray(0, 2 * MB).equals(whole.subarray(0, 2 * MB)), `pieces of ${piece}: its start`)
      assert.ok(kept.subarray(-2 * MB).equals(whole.subarray(-2 * MB)), `pieces of ${piece}: its end`)
    }
  })

  await test('a file that prints without end costs the runner a few MB, and is stopped and named', () => {
    // Each piece waits until the last one is written: a slow reader slows it, and never breaks it.
    write('p.test.ts', "console.log('p begins')", "const b = 'x'.repeat(100_000) + '\\n'",
      'const go = () => { process.stdout.write(b, () => setImmediate(go)) }', 'go()')
    const r = run({ UNIT_JOBS: '2', UNIT_FILE_TIMEOUT_S: '10' }, 'p.test', 'y.test')
    assert.equal(r.status, 1, r.err)
    assert.match(r.err, /\[x\] tests\/unit\/p\.test\.ts did not end within 10 s/)
    assert.match(r.out, /:\np begins\nx/)
    assert.match(r.out, /\[output\] [\d.]+ MB left out here/)
    assert.ok(r.out.length < 6_000_000, `${r.out.length} characters printed`)
    fs.rmSync(path.join(unit, 'p.test.ts'))
  })

  // Root may write anywhere, and Windows has no such permission.
  if (process.platform === 'win32' || process.getuid?.() === 0) console.log('  skip - a file that can\'t start')
  else await test('a file that can\'t start fails by name, and the files beside it go on', () => {
    // j takes away the right to make folders, k ends then, and l, next in its lane, can't start; j gives it back once
    // the runner has said so.
    write('j.test.ts', ...spans('j', 'true', "import os from 'node:os'", 'fs.chmodSync(os.tmpdir(), 0o555)',
      "note('no folders')", "const said = () => fs.readFileSync(process.env.MARKS + '/err', 'utf8')",
      "for (let i = 0; i < 300 && !said().includes('could not start'); i++) await new Promise(r => setTimeout(r, 100))",
      'fs.chmodSync(os.tmpdir(), 0o755)'))
    write('k.test.ts', ...spans('k', "log().includes('no folders')"))
    write('l.test.ts', "console.log('l runs')")
    const r = run({ UNIT_JOBS: '2' }, 'j.test', 'k.test', 'l.test')
    assert.equal(r.status, 0, r.out + r.err)
    assert.match(r.err, /\[!\] tests\/unit\/l\.test\.ts could not start: EACCES/)
    assert.match(r.err, /FLAKY: 1 unit test file\(s\) passed only on a retry[^\n]*\n {2}l\.test\.ts/)
    assert.equal(r.out.match(/^l runs$/gm)?.length, 1)
    assert.ok(r.log.includes('end j'), r.log.join(', '))
    for (const f of ['j', 'k', 'l']) fs.rmSync(path.join(unit, `${f}.test.ts`))
  })

  await test('a file whose process can\'t be made fails by name, and the files beside it go on', () => {
    // As when too many files are open: no streams, then an error. A preload stands in for it, once, for n, and in the
    // runner only (tsx starts a second process too).
    const preload = path.join(repo, 'no-spawn.cjs')
    fs.writeFileSync(preload, [
      "const cp = require('node:child_process'), { EventEmitter } = require('node:events')",
      'const { spawn } = cp',
      "let failed = !String(process.argv[1]).endsWith('unit-tests.mjs')",
      'cp.spawn = (command, args, options) => {',
      "  if (failed || !String(args?.at(-1)).endsWith('n.test.ts')) return spawn(command, args, options)",
      '  failed = true',
      '  const child = new EventEmitter()',
      "  process.nextTick(() => child.emit('error', new Error('spawn EMFILE')))",
      '  return child',
      '}',
      "require('node:module').syncBuiltinESMExports()",
    ].join('\n'))
    write('n.test.ts', "console.log('n runs')")
    write('o.test.ts', "console.log('o runs')")
    const r = run({ UNIT_JOBS: '2', NODE_OPTIONS: `--require ${JSON.stringify(preload)}` }, 'n.test', 'o.test')
    assert.equal(r.status, 0, r.out + r.err)
    assert.match(r.err, /spawn EMFILE/)
    assert.match(r.err, /FLAKY: 1 unit test file\(s\) passed only on a retry[^\n]*\n {2}n\.test\.ts/)
    assert.deepEqual([times(r.out, 'n runs'), times(r.out, 'o runs')], [1, 1])
    for (const f of ['n', 'o']) fs.rmSync(path.join(unit, `${f}.test.ts`))
  })

  await test('a process a file leaves running, holding its output open, holds neither its lane nor the run', () => {
    write('l.test.ts', "import { spawn } from 'node:child_process'",
      "const left = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'inherit' })",
      "left.unref(); console.log('left ' + left.pid)")
    const at = process.hrtime()
    const r = run({ UNIT_JOBS: '2' }, 'l.test', 'y.test')
    const secs = process.hrtime(at)[0]
    const left = Number(/^left (\d+)$/m.exec(r.out)?.[1])
    try { process.kill(left) } catch { /* it has ended */ }
    assert.equal(r.status, 0, r.out + r.err)
    assert.ok(secs < 40, `the run took ${secs} s`)
    for (const f of ['l', 'y']) fs.rmSync(path.join(unit, `${f}.test.ts`))
  })

  await test('one file alone shows its output as it comes, with no lanes', () => {
    write('z.test.ts', "console.log('z')")
    const r = run({ UNIT_JOBS: '4' }, 'z.test')
    assert.equal(r.status, 0)
    assert.match(r.out, /^\[1\/1\] tests\/unit\/z\.test\.ts, 0 s in\nz\n\[done\] all 1 unit tests passed/m)
    fs.rmSync(path.join(unit, 'z.test.ts'))
  })

  await test('UNIT_JOBS=1: one at a time, in the list\'s order', () => {
    write('c.test.ts', ...spans('c', 'true'))
    write('u.test.ts', ...spans('u', 'true'))
    const r = run({ UNIT_JOBS: '1' }, 'c.test', 't.test', 'u.test')
    assert.equal(r.status, 0, r.out + r.err)
    assert.deepEqual(r.log, ['begin c', 'end c', 'begin t', 'end t', 'begin u', 'end u'])
    assert.doesNotMatch(r.out, /\[lanes\]|\[ended\]/)
  })

  if (process.platform === 'win32') {
    console.log('  skip - a SIGINT to the runner alone (macOS and Linux only)')
  } else {
    await test('a SIGINT to the runner alone stops every running file, and what they printed still comes', async () => {
      // Each says it is running once its output has left it.
      for (const f of ['s1', 's2']) {
        write(`${f}.test.ts`, ...spans(f, 'false').slice(0, 4), 'setInterval(() => {}, 1000)',
          "process.stdout.write('x'.repeat(300_000) + ' whole\\n', () => note('pid ' + process.pid))")
      }
      fs.rmSync(path.join(marks, 'log'), { force: true })
      const child = spawn(process.execPath, [path.join(repo, 'scripts', 'unit-tests.mjs'), 's1.test', 's2.test'],
        { cwd: repo, detached: true, stdio: ['ignore', 'pipe', 'ignore'], env: settings({ UNIT_JOBS: '2' }) })
      let out = ''
      child.stdout.on('data', part => { out += part })
      const ended = new Promise(resolve => { child.on('close', resolve) })
      const pids = () => {
        let text = ''
        try { text = fs.readFileSync(path.join(marks, 'log'), 'utf8') } catch { /* neither has begun */ }
        return [...text.matchAll(/^pid (\d+)/gm)].map(m => Number(m[1]))
      }
      const sleep = (ms: number) => new Promise(resolve => { setTimeout(resolve, ms) })
      for (let i = 0; i < 300 && pids().length < 2; i++) await sleep(100)
      assert.equal(pids().length, 2, 'both running')
      child.kill('SIGINT')
      assert.equal(await ended, 130)
      assert.equal(times(out, `${'x'.repeat(300_000)} whole`), 2, `${out.length} characters came`)
      const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
      for (let i = 0; i < 50 && pids().some(alive); i++) await sleep(100)
      assert.deepEqual(pids().filter(alive), [])
    })
  }
} finally {
  fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
console.log('unit-runner-lanes: all passed')
