// The first match of a path, without collecting the rest (lib/jsonpath-first.ts): random replies and paths of every
// kind of step give the very value jsonpath-plus lists first; a path that repeats `..` answers at once on a small
// nested reply, where jsonpath-plus ran out of memory; one that finds nothing stops with an error. Seeded: the same
// cases each run.
import assert from 'node:assert/strict'
import { JSONPath } from 'jsonpath-plus'
import firstMod from '../../server/src/lib/jsonpath-first'
import extractMod from '../../server/src/lib/jsonpath-extract'

const { firstMatch, PATH_TOO_WIDE } = firstMod as typeof import('../../server/src/lib/jsonpath-first')
const { extractOutcome } = extractMod as typeof import('../../server/src/lib/jsonpath-extract')

// mulberry32: a simple multiply-and-add generator repeats after a few thousand draws in doubles.
let seed = 11
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)]

const KEYS = ['a', 'b', 'c', 'id', 'length', '0', '1', '*', '..', '^', '~', '$', 'a,b', 'a.b', '@string()', '`a', '0:2',
  'undefined', '']
function randomValue(depth: number): unknown {
  const r = rand()
  if (depth > 3 || r < 0.25) return pick([1, 0, -2.5, 'Ada', '', 'xyz', null, true, false])
  const n = Math.floor(rand() * 4)
  if (r < 0.55) return Array.from({ length: n }, () => randomValue(depth + 1))
  // Mostly plain keys; now and then one spelled like a step.
  const key = () => (rand() < 0.85 ? pick(KEYS.slice(0, 7)) : pick(KEYS))
  return Object.fromEntries(Array.from({ length: n }, () => [key(), randomValue(depth + 1)]))
}
const PLAIN = ['.a', '.b', '.c', '.id', '.length', '[0]', '[1]', '[2]', '["a"]', '["a.b"]']
const WIDE = ['.*', '[*]', '..*', '..a', '..b', '..id', '..length']
const QUOTED = ['*', '..', '^', '^^', '~', '$', 'a,b', 'a,*', 'b,0', '0:2', '-1:', '::2', '1:0', '@string()',
  '@object()', '@scalar()', '@null()', '@integer()', '@array()', '@type', '`a', '#1', '#0', '(1)', '?(1)', '..a', 'a^',
  '^a', '^b', '^*', '^^a', '^..id',  ''].map(k => `["${k}"]`)

type Read = { matched: boolean; value: unknown } | 'throw'
function theirs(json: unknown, path: string): Read {
  try {
    const r = JSONPath({ path, json: json as any, eval: false }) as unknown[] | undefined
    return r?.length ? { matched: true, value: r[0] } : { matched: false, value: null }
  } catch { return 'throw' }
}
function ours(json: unknown, path: string): Read {
  try { return firstMatch(json, path) } catch { return 'throw' }
}
const same = (a: Read, b: Read) => (a === 'throw' || b === 'throw' ? a === b
  : a.matched === b.matched && Object.is(a.value, b.value))

let compared = 0, hits = 0, wide = 0, ups = 0, threw = 0
const differ: string[] = []
for (let n = 0; n < 150_000; n++) {
  const json = randomValue(0)
  const path = '$' + Array.from({ length: 1 + Math.floor(rand() * 4) }, () => {
    const r = rand()
    return r < 0.35 ? pick(PLAIN) : r < 0.75 ? pick(WIDE) : pick(QUOTED)
  }).join('')
  const want = theirs(json, path), got = ours(json, path)
  compared++
  if (want === 'throw') {
    threw++
    // A first step above the reply itself: jsonpath-plus throws on its own answer, here nothing is found.
    const above = /^\$\["[\^~@]/.test(path) && got !== 'throw' && !got.matched
    if (got !== 'throw' && !above) differ.push(`${path} ${JSON.stringify(json)} ${JSON.stringify(got)}`)
    continue
  }
  if (want.matched) { hits++; if (/\.\.|\*/.test(path)) wide++; if (path.includes('^')) ups++ }
  if (!same(got, want)) differ.push(`${path} ${JSON.stringify(json)} ${JSON.stringify(want)} ${JSON.stringify(got)}`)
}
console.log(`     ${compared} compared: ${hits} matched (${wide} with a wildcard or .., ${ups} with ^), `
  + `${threw} refused by both`)
assert.deepEqual(differ.slice(0, 8), [], `${differ.length} differ`)
assert.ok(hits > 10_000 && wide > 8_000 && ups > 100 && threw > 300, 'the cases cover every kind of step')
console.log('ok   random paths give the very value jsonpath-plus lists first')

// The reply that ran the server out of memory: 607 bytes, {"a":{"a":...}} 100 deep.
let nested: unknown = 1
for (let i = 0; i < 100; i++) nested = { a: nested }
assert.ok(JSON.stringify(nested).length < 700)
const deepest = (path: string) => {
  const from = performance.now()
  const got = extractOutcome(nested, path)
  return { got, ms: performance.now() - from }
}
const repeated = deepest('$..*..*..*..*')
assert.ok(repeated.got.matched && repeated.ms < 1000, `answered in ${Math.round(repeated.ms)} ms`)
assert.deepEqual(repeated.got.value, (nested as any).a.a.a.a)
console.log('ok   a path that repeats .. on a nested reply answers at once')

// Nothing to find: the walk stops at its limit with the reason, not after billions of values.
for (const path of ['$..*..*..*..*..*.nope', '$..a..a..a..a..a..nope']) {
  const { got } = deepest(path)
  assert.deepEqual(got, { matched: false, value: null, error: PATH_TOO_WIDE }, path)
}
// Quoted keys that aren't there are a plain miss, whatever jsonpath-plus makes of them (extractOutcome).
assert.deepEqual(deepest(`$${'["a,a"]'.repeat(60)}.nope`).got, { matched: false, value: null })
console.log('ok   the same walk with nothing to find stops with the reason')

// A real reply is inside the limit however long it is: the most numbers an 8 MB answer holds, looked through twice.
const long = { items: Array.from({ length: 4_000_000 }, () => 1), last: { found: 'yes' } }
assert.equal(extractOutcome(long, '$..found').value, 'yes')
for (const path of ['$..nope', '$..*..nope']) {
  assert.deepEqual(extractOutcome(long, path), { matched: false, value: null }, path)
}
console.log('ok   one or two .. over a long reply read all of it')
