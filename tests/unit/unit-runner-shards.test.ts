// Over 200 lines: one way of splitting, its lists, times and callers.
// CI splits the unit tests over 3 runners per platform (.github/workflows/checks.yml) and the browser tests over 4
// (e2e.yml), each runner working out its own share (scripts/unit-shards.mjs) from the times of the slow files
// (tests/times.json). Every file must run on exactly one of them: none twice, none on no runner at all, which would
// pass CI without ever running. Checked here: that, for lists of 0 to 12 files, 1 to 5 shares and any times, and for
// this checkout's own unit tests and specs on both platforms; that the specs are listed by Playwright's own rule, and
// each name it is given matches that file alone; that the shares come out even; that the times are read from logs as
// GitHub writes them, and one that is no number stops the run; a share that isn't k/n is refused; the unit runner runs
// only its share's files, printing each one's start, and a share with none passes; and each workflow's list of shards
// is 1 to the n it asks for, with each platform's result under the name main's required check uses. The runner runs on
// a scratch copy of the repository's layout, finding tsx in this checkout's node_modules through NODE_PATH, as
// unit-runner-limit.test.ts does; it has no times.json, so its files count alike.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { filesOfShard, parseShard, readTimes, specCost, specFiles, specPattern, unitCost }
  from '../../scripts/unit-shards.mjs'
import { kindOf, specTimes, tableOf, unitTimes } from '../../scripts/unit-times.mjs'

async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  await fn()
  console.log(`  ok - ${name}`)
}

// Every file in exactly one share, each share in the list's order, and shares no more than one file apart.
function checkSplit(files: string[], n: number): void {
  const shares = Array.from({ length: n }, (_, i) => filesOfShard(files, { k: i + 1, n }))
  const all = shares.flat()
  assert.equal(all.length, files.length, `${files.length} files in ${n}: ${JSON.stringify(shares)}`)
  assert.deepEqual([...all].sort(), [...files].sort(), `${files.length} files in ${n}`)
  for (const share of shares) assert.deepEqual(share, files.filter(f => share.includes(f)), 'in the list order')
  const sizes = shares.map(s => s.length)
  assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1, `${files.length} files in ${n}: sizes ${sizes}`)
}

await test('every file goes to exactly one share, in order, the shares at most one file apart', () => {
  for (let count = 0; count <= 12; count++) {
    const files = Array.from({ length: count }, (_, i) => `f${String(i).padStart(2, '0')}.test.ts`)
    for (let n = 1; n <= 5; n++) checkSplit(files, n)
    assert.deepEqual(filesOfShard(files, null), files, 'no share: every file')
  }
  const own = fs.readdirSync(path.join('tests', 'unit')).filter(f => f.endsWith('.test.ts')).sort()
  assert.ok(own.includes('unit-runner-shards.test.ts'))
  for (let n = 1; n <= 5; n++) checkSplit(own, n)
})

// Each file in one share, whatever the costs, and no share longer than the shortest plus one file.
function checkFair(files: string[], n: number, cost: (file: string) => number, what: string): number[] {
  const shares = Array.from({ length: n }, (_, i) => filesOfShard(files, { k: i + 1, n }, cost))
  assert.deepEqual(shares.flat().sort(), [...files].sort(), `${what}: every file once`)
  for (const share of shares) {
    assert.deepEqual(share, files.filter(f => share.includes(f)), `${what}: in the list order`)
  }
  const loads = shares.map(share => share.reduce((sum, f) => sum + cost(f), 0))
  const longest = Math.max(0, ...files.map(cost))
  assert.ok(Math.max(...loads) - Math.min(...loads) <= longest + 1e-9, `${what}: ${loads.map(Math.round)}`)
  return loads
}
await test('any times: every file in exactly one share, the shares as even as the longest file allows', () => {
  let seed = 7
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
  for (let round = 0; round < 200; round++) {
    const costs = new Map(Array.from({ length: Math.floor(random() * 13) }, (_, i) =>
      [`f${String(i).padStart(2, '0')}.test.ts`, random() < 0.3 ? 0 : random() < 0.2 ? 100 : random() * 9]))
    for (let n = 1; n <= 5; n++) checkFair([...costs.keys()], n, f => costs.get(f)!, `round ${round}, ${n} shares`)
  }
})

await test('this checkout: every unit test and spec in one share, on both platforms, the shares within 5%', () => {
  const dir = path.join('tests', 'unit')
  const own = fs.readdirSync(dir).filter(f => f.endsWith('.test.ts')).sort()
  const specs = specFiles(path.join('tests', 'e2e'))
  assert.ok(specs.length > 200 && specs.includes('update-notice.spec.ts'), `${specs.length} specs`)
  const even = (loads: number[], what: string) =>
    assert.ok(Math.max(...loads) <= 1.05 * Math.min(...loads), `${what}: ${loads.map(Math.round)}`)
  for (const platform of ['linux', 'win32']) {
    even(checkFair(own, 3, unitCost(dir, own, readTimes(), platform), `unit, ${platform}`), `unit, ${platform}`)
  }
  even(checkFair(specs, 4, specCost(), 'e2e'), 'e2e')
  // The same share on machines with more or fewer cores: a file could otherwise be on two runners, or on none.
  assert.ok(!/availableParallelism|cpus\(|lanesFrom|UNIT_JOBS/.test(
    fs.readFileSync(path.join('scripts', 'unit-shards.mjs'), 'utf8')))
})

await test('a file counts its platform\'s time, a quarter of it when 4 run at once; an unlisted one a little', () => {
  const dir = path.join('tests', 'unit')
  // run-clear-big measures time, so it runs alone; unit-runner-shards runs beside others.
  const [alone, beside] = ['run-clear-big.test.ts', 'unit-runner-shards.test.ts']
  const times = { unit: { [alone]: [40, 20], [beside]: [8, 4] }, e2e: { 'x.spec.ts': 9 } }
  for (const [platform, seconds] of [['linux', [40, 2]], ['darwin', [40, 2]], ['win32', [20, 1]]] as const) {
    const cost = unitCost(dir, [alone, beside], times, platform)
    assert.deepEqual([cost(alone), cost(beside)], seconds, platform)
  }
  const none = unitCost(dir, [alone, beside], { unit: {}, e2e: {} }, 'linux')
  assert.ok(none(alone) > none(beside) && none(beside) > 0)
  assert.deepEqual([specCost(times)('x.spec.ts'), specCost(times)('y.spec.ts') > 0], [9, true])
})

await test('a time that is no number of seconds stops the run: it would leave files on no share', () => {
  const files = ['a.spec.ts', 'b.spec.ts', 'c.spec.ts']
  for (const bad of ['85', NaN, -1, [3, 3], Infinity]) {
    const cost = specCost({ unit: {}, e2e: { 'b.spec.ts': bad } } as unknown as ReturnType<typeof readTimes>)
    for (const k of [1, 2]) {
      assert.throws(() => filesOfShard(files, { k, n: 2 }, cost), /the time of b\.spec\.ts must be a number of seconds/)
    }
  }
})

await test('the specs are listed as Playwright finds them, and each name given to it matches that file alone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unit-shards-specs-'))
  try {
    const specs = ['a.spec.ts', 'a.spec.tsx', 'b-a.spec.ts', 'c.test.ts', 'd.spec.mts', 'deep/er/a.spec.ts',
      'e+1.spec.js', 'f (copy).spec.ts', 'g[1].spec.ts', 'h$.spec.ts']
    fs.mkdirSync(path.join(dir, 'deep', 'er'), { recursive: true })
    for (const f of [...specs, 'helpers.ts', 'spec.ts', 'a.spec.ts.snap', 'deep/notes.md']) {
      fs.writeFileSync(path.join(dir, f), '')
    }
    assert.deepEqual(specFiles(dir), [...specs].sort())
    for (const f of specs) {
      // As Playwright reads a name: a pattern, whatever its case, tried on the whole path (playwright/lib/util.js).
      const re = new RegExp(specPattern(`tests/e2e/${f}`), 'i')
      assert.deepEqual(specs.filter(other => re.test(`/home/me/cubex/tests/e2e/${other}`)), [f])
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

await test('the times are read from the runners\' logs', () => {
  const log = ['\ufeff2026-12-25T10:00:00.0000000Z [1/4] tests/unit/a.test.ts, 0 s in',
    '2026-12-25T10:00:00.1000000Z [2/4] tests/unit/b.test.ts, 0 s in',
    '2026-12-25T10:00:04.0000000Z [ended] tests/unit/b.test.ts, after 3.9 s:', '2026-12-25T10:00:04.0000000Z ok',
    '2026-12-25T10:00:06.0000000Z [ended] tests/unit/a.test.ts, after 6.0 s:',
    '2026-12-25T10:00:06.5000000Z [3/4] tests/unit/c.test.ts, 6 s in',
    '2026-12-25T10:00:18.5000000Z [4/4] tests/unit/d.test.ts, 18 s in',
    '2026-12-25T10:00:19.0000000Z [done] all 4 unit tests passed (19s)'].join('\n')
  assert.deepEqual(unitTimes(log), { 'b.test.ts': 3.9, 'a.test.ts': 6, 'c.test.ts': 12, 'd.test.ts': 0.5 })
  assert.deepEqual(specTimes([
    'Z   ✓    1 [chromium] › tests/e2e/x.spec.ts:24:1 › a row (in Cubex) is kept (2.5s)',
    'Z   ✘    2 [chromium] › tests/e2e/x.spec.ts:30:1 › fails (9.0s)',
    'Z   ✓    3 [chromium] › tests/e2e/x.spec.ts:30:1 › fails (retry #1) (500ms)',
    'Z   ✓    4 [chromium] › tests/e2e/y.spec.ts:9:3 › long › one (1.1m)'].join('\n')),
  { 'x.spec.ts': 3, 'y.spec.ts': 66 })
  // The jobs' names in a CI run, a release's run (which calls CI's) and a run of Windows passes.
  assert.deepEqual(['Linux / Unit tests 1/3', 'CI / Linux / Unit tests 1/3', 'Windows / Unit tests 2/3',
    'CI / Windows / Unit tests 3/3', 'Pass 2 / Unit tests 1/3', 'E2E 4/4', 'E2E', 'Linux / Typecheck + Build',
    'Pass 1, named files'].map(kindOf), ['linux', 'linux', 'windows', 'windows', 'windows', 'e2e', null, null, null])
})

await test('the table lists the slow files, and one timed on one platform counts as much on the other', () => {
  const seen = { linux: { 'a.test.ts': [9, 30, 10], 'b.test.ts': [1], 'c.test.ts': [7] },
    windows: { 'a.test.ts': [20], 'b.test.ts': [2], 'd.test.ts': [8.4] },
    e2e: { 'x.spec.ts': [12.4], 'y.spec.ts': [1] } }
  assert.deepEqual(tableOf(seen), {
    unit: { 'a.test.ts': [10, 20], 'c.test.ts': [7, 7], 'd.test.ts': [8, 8] }, e2e: { 'x.spec.ts': 12 } })
})

await test('UNIT_SHARD unset or empty means every file; k/n is read; anything else is refused', () => {
  assert.equal(parseShard(undefined), null)
  assert.equal(parseShard(''), null)
  assert.deepEqual(parseShard('1/1'), { k: 1, n: 1 })
  assert.deepEqual(parseShard('2/3'), { k: 2, n: 3 })
  assert.deepEqual(parseShard('3/3'), { k: 3, n: 3 })
  for (const bad of ['0/3', '4/3', '1/0', '0/0', '3', '/3', '1/', 'a/b', '-1/3', '1.5/3', ' 1/3', '1/3 ', '1/3/3']) {
    const quoted = bad.replace(/[.*+?/]/g, '\\$&')
    assert.throws(() => parseShard(bad), new RegExp(`UNIT_SHARD must be k/n .*, not '${quoted}'`))
  }
})

// A scratch repository with five test files, each printing its own name.
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'unit-shards-'))
fs.mkdirSync(path.join(repo, 'scripts'))
fs.mkdirSync(path.join(repo, 'tests', 'unit'), { recursive: true })
for (const f of ['unit-tests.mjs', 'unit-shards.mjs', 'unit-lanes.mjs']) {
  fs.copyFileSync(path.join('scripts', f), path.join(repo, 'scripts', f))
}
fs.writeFileSync(path.join(repo, 'package.json'), '{ "type": "module" }\n')
const scratch = ['a', 'b', 'c', 'd', 'e']
for (const f of scratch) fs.writeFileSync(path.join(repo, 'tests', 'unit', `${f}.test.ts`), `console.log('ran ${f}')\n`)
const run = (shard: string | undefined, ...names: string[]) => {
  // One file at a time, so they run in the list's order (unit-runner-lanes.test.ts: several at once).
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_PATH: path.resolve('node_modules'), UNIT_JOBS: '1' }
  if (shard === undefined) delete env.UNIT_SHARD
  else env.UNIT_SHARD = shard
  const r = spawnSync(process.execPath, [path.join(repo, 'scripts', 'unit-tests.mjs'), ...names], {
    cwd: repo, encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL', env,
  })
  return { status: r.status, out: r.stdout, err: r.stderr, ran: [...r.stdout.matchAll(/^ran (\w)$/gm)].map(m => m[1]) }
}

await test('the runner runs only its share of the files, and the shares together run each file once', () => {
  const first = run('1/2')
  assert.equal(first.status, 0, first.err)
  assert.deepEqual(first.ran, ['a', 'c', 'e'])
  assert.match(first.out, /^\[shard 1\/2\] 3 of 5 unit test files$/m)
  assert.match(first.out, /^\[done\] all 3 unit tests of shard 1\/2 passed/m)
  const second = run('2/2')
  assert.equal(second.status, 0, second.err)
  assert.deepEqual(second.ran, ['b', 'd'])
  const whole = run(undefined)
  assert.equal(whole.status, 0, whole.err)
  assert.deepEqual(whole.ran, scratch)
  assert.match(whole.out, /^\[done\] all 5 unit tests passed/m)
  const starts = [...whole.out.matchAll(/^\[(\d)\/5\] tests\/unit\/(\w)\.test\.ts, \d+ s in$/gm)].map(m => m[1] + m[2])
  assert.deepEqual(starts, ['1a', '2b', '3c', '4d', '5e'], 'each file\'s start, numbered')
  assert.doesNotMatch(whole.out, /shard/)
})

await test('a name filter comes first, then the share; a share left with no files passes', () => {
  const r = run('2/2', 'c')
  assert.equal(r.status, 0, r.err)
  assert.deepEqual(r.ran, [])
  assert.match(r.out, /^\[shard 2\/2\] 0 of 1 unit test files$/m)
  assert.match(r.out, /^\[done\] no unit tests of shard 2\/2$/m)
})

await test('a UNIT_SHARD that is not k/n stops the runner before any test, with exit 2', () => {
  for (const bad of ['4/3', 'second']) {
    const r = run(bad)
    assert.equal(r.status, 2, r.err)
    assert.deepEqual(r.ran, [])
    assert.match(r.err, /UNIT_SHARD must be k\/n/)
  }
})

fs.rmSync(repo, { recursive: true, force: true })

await test('CI runs shards 1 to n with UNIT_SHARD k/n, and keeps each platform\'s result under its old name', () => {
  const checks = fs.readFileSync(path.join('.github', 'workflows', 'checks.yml'), 'utf8')
  const list = [...checks.matchAll(/^ {8}shard: \[([\d, ]+)\]$/gm)]
  assert.equal(list.length, 1, 'one list of shards')
  const shards = list[0][1].split(',').map(s => Number(s.trim()))
  const totals = [...checks.matchAll(/UNIT_SHARD: \$\{\{ matrix\.shard \}\}\/(\d+)$/gm)].map(m => Number(m[1]))
  assert.equal(totals.length, 1, 'one UNIT_SHARD')
  assert.deepEqual(shards, Array.from({ length: totals[0] }, (_, i) => i + 1))
  const e2e = fs.readFileSync(path.join('.github', 'workflows', 'e2e.yml'), 'utf8')
  const parts = /^ {8}shard: \[([\d, ]+)\]$/m.exec(e2e)![1].split(',').map(p => Number(p.trim()))
  const asked = [...e2e.matchAll(/e2e-harness\.mjs --no-build --shard=\$\{\{ matrix\.shard \}\}\/(\d+)$/gm)]
  assert.equal(asked.length, 1, 'one run of the browser tests')
  assert.deepEqual(parts, Array.from({ length: Number(asked[0][1]) }, (_, i) => i + 1))
  // The files whose change runs the browser tests: the ones that decide the split too.
  const ships = new RegExp([...e2e.matchAll(/^ {10}ships=["'](?:\$ships)?(.+)["']$/gm)].map(m => m[1]).join(''))
  for (const f of ['tests/times.json', 'scripts/unit-shards.mjs', 'tests/e2e/a.spec.ts', 'server/src/index.ts']) {
    assert.ok(ships.test(f), `${f} runs the browser tests`)
  }
  assert.ok(!ships.test('docs/guide.md') && !ships.test('tests/unit/a.test.ts'), `${ships}`)
  const ci = fs.readFileSync(path.join('.github', 'workflows', 'ci.yml'), 'utf8')
  for (const [job, runner, name] of [
    ['linux', 'ubuntu-latest', 'Typecheck + Unit tests + Build'],
    ['windows', 'windows-latest', 'Typecheck + Unit tests + Build (Windows)'],
  ]) {
    const title = `${job[0].toUpperCase()}${job.slice(1)}`
    assert.ok(ci.includes(`  ${job}:\n    name: ${title}\n    uses: ./.github/workflows/checks.yml\n`
      + `    with:\n      os: ${runner}\n      ref: \${{ inputs.ref }}\n    needs: tested\n`
      + '    if: ${{ !cancelled() && (inputs.ref != \'\' || needs.tested.outputs.passed != \'true\') }}\n'),
    `${job} runs checks.yml on ${runner}, unless this exact code passed before (ci-tested.test.ts)`)
    assert.ok(ci.includes(`  ${job}-result:\n    name: ${name}\n    needs: [tested, ${job}]\n`
      + '    if: ${{ always() }}\n'),
      `${name}: after ${job}, whatever its result`)
    assert.ok(ci.includes(`          RESULT: \${{ needs.${job}.result }}\n`), `${name} reads ${job}'s result`)
  }
  assert.equal([...ci.matchAll(/^ {10}test "\$RESULT" = success$/gm)].length, 2, 'each result passes only on success')
})

console.log('unit-runner-shards: all passed')
