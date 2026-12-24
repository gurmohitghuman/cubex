// The first match of a path, without collecting the rest (lib/jsonpath-first.ts): random replies and paths of every
// kind of step give the value jsonpath-plus lists first; a path that repeats `..` answers at once, match or none, on
// replies where jsonpath-plus ran out of memory or took seconds; what is still too much stops with an error.
// Seeded: the same cases each run (JSONPATH_SEED tries others).
import assert from 'node:assert/strict'
import { JSONPath } from 'jsonpath-plus'
import firstMod from '../../server/src/lib/jsonpath-first'
import extractMod from '../../server/src/lib/jsonpath-extract'

const { firstMatch, PATH_TOO_WIDE } = firstMod as typeof import('../../server/src/lib/jsonpath-first')
const { extractOutcome } = extractMod as typeof import('../../server/src/lib/jsonpath-extract')

// mulberry32: a simple multiply-and-add generator repeats after a few thousand draws in doubles.
let seed = Number(process.env.JSONPATH_SEED ?? 11)
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)]

// Quoted keys jsonpath-plus throws on or loses, though the reply has them. It is given plain names for them.
const MISREAD: Record<string, string> = { '@type': 'zA', '(note)': 'zB', '?(1)': 'zC', '#1': 'zD', 'Phone #2': 'zE' }
const plainName = (key: string) => MISREAD[key] ?? key
const asIs = (key: string) => key
// Keys, and a value that is a key (what `~` finds).
const renamed = (v: unknown): unknown => (Array.isArray(v) ? v.map(renamed) : v && typeof v === 'object'
  ? Object.fromEntries(Object.entries(v).map(([k, x]) => [plainName(k), renamed(x)]))
  : typeof v === 'string' ? plainName(v) : v)

const KEYS = ['a', 'b', 'c', 'id', 'length', '0', '1', '*', '..', '^', '~', '$', 'a,b', 'a.b', '@string()', '`a', '0:2',
  'undefined', '', ...Object.keys(MISREAD)]
let count = 100
function randomValue(depth: number): unknown {
  const r = rand()
  // Mostly numbers used once, so an equal value is the same value.
  if (depth > 3 || r < 0.25) return rand() < 0.6 ? ++count : pick(['Ada', '', 0, -2.5, null, true, false])
  const n = Math.floor(rand() * 4)
  if (r < 0.55) return Array.from({ length: n }, () => randomValue(depth + 1))
  // Mostly plain keys; now and then one spelled like a step.
  const key = () => (rand() < 0.7 ? pick(KEYS.slice(0, 7)) : pick(KEYS))
  return Object.fromEntries(Array.from({ length: n }, () => [key(), randomValue(depth + 1)]))
}
const PLAIN = ['.a', '.b', '.c', '.id', '.length', '[0]', '[1]', '[2]', '["a"]', '["a.b"]']
const WIDE = ['.*', '[*]', '..*', '..a', '..b', '..id', '..length']
const QUOTED = ['*', '..', '^', '^^', '~', '$', 'a,b', 'a,*', 'b,0', 'a,a', '~,a', '0:2', '-1:', '::2', '1:0',
  '@string()', '@object()', '@scalar()', '@null()', '@integer()', '@array()', '`a', '..a', 'a^', '^a', '^b', '^*',
  '^^a', '^~', '^..id', '', ...Object.keys(MISREAD), ...Object.keys(MISREAD)]

let compared = 0, hits = 0, wide = 0, ups = 0, misread = 0
const differ: string[] = []
for (let n = 0; n < 150_000; n++) {
  const json = randomValue(0)
  const steps = Array.from({ length: 1 + Math.floor(rand() * 4) }, () => {
    const r = rand()
    return r < 0.35 ? pick(PLAIN) : r < 0.75 ? pick(WIDE) : { quoted: pick(QUOTED) }
  })
  const spelled = (name: (key: string) => string) =>
    `$${steps.map(s => (typeof s === 'string' ? s : `["${name(s.quoted)}"]`)).join('')}`
  const path = spelled(asIs), theirs = spelled(plainName)
  let want: unknown[] | undefined
  let above = false
  try {
    want = JSONPath({ path: theirs, json: renamed(json) as any, eval: false }) as unknown[] | undefined
  } catch {
    // A first step above the reply itself (its parent, its name, its type): jsonpath-plus throws on its own answer.
    above = /^\$\["(\^|~|@\w+\(\))/.test(path)
    if (!above) differ.push(`${path} ${JSON.stringify(json)} jsonpath-plus threw`)
  }
  const got = firstMatch(json, path)
  compared++
  if (want?.length) {
    hits++
    if (/\.\.|\*/.test(path)) wide++
    if (path.includes('^')) ups++
    if (path !== theirs) misread++
  }
  const same = want?.length ? got.matched && JSON.stringify(renamed(got.value)) === JSON.stringify(want[0])
    : !got.matched
  if (!same) differ.push(`${path} ${JSON.stringify(json)} ${JSON.stringify(want?.[0])} ${JSON.stringify(got)}`)
}
console.log(`     ${compared} compared: ${hits} matched (${wide} with a wildcard or .., ${ups} with ^, ${misread} with `
  + 'a key jsonpath-plus misreads)')
assert.deepEqual(differ.slice(0, 8), [], `${differ.length} differ`)
assert.ok(hits > 10_000 && wide > 8_000 && ups > 100 && misread > 150, 'the cases cover every kind of step')
console.log('ok   random paths give the value jsonpath-plus lists first')

// Keys real answers have, after a wildcard: the row failed before, though the key was there.
const people = { '@graph': [{ '@type': 'Person', 'Phone #1': '555-0100', '(note)': 'x' }, { name: 'Ada' }] }
for (const [path, value] of [['$["@graph"][*]["@type"]', 'Person'], ['$..["@type"]', 'Person'],
  ['$["@graph"][*]["Phone #1"]', '555-0100'], ['$..["(note)"]', 'x'], ['$["@graph"][*].name', 'Ada']]) {
  assert.deepEqual(extractOutcome(people, path), { matched: true, value }, path)
}
assert.deepEqual(extractOutcome(people, '$..["@id"]'), { matched: false, value: null })
// The # of such a key is another character while the path is split: never one the path has.
const icon = String.fromCharCode(0xe000)
const icons = [{ [icon]: 'home', '#': 'hash', [`${icon}#1`]: 'first' }]
assert.equal(extractOutcome(icons, `$[*]["${icon}"]`).value, 'home')
assert.equal(extractOutcome(icons, `$[*]["${icon}#1"]`).value, 'first')
console.log('ok   keys such as "@type" and "Phone #1" read after a wildcard')

// A filter or a script (a path saved before they were refused) still fails, and only where the walk comes to it.
for (const path of ['$.a[?(@ > 0)]', '$.a[(@.length-1)]', '$..a[?(@ > 0)]["(note)"]']) {
  assert.match(extractOutcome({ a: [1] }, path).error ?? '', /filters and scripts are not supported/, path)
  assert.deepEqual(extractOutcome({ b: 1 }, path), { matched: false, value: null }, path)
}
console.log('ok   a filter or a script is never evaluated')

// The reply that ran the server out of memory: 607 bytes, {"a":{"a":...}} 100 deep. With nothing to find there are
// billions of ways through it, and it answers as fast.
let nested: unknown = 1
for (let i = 0; i < 100; i++) nested = { a: nested }
assert.ok(JSON.stringify(nested).length < 700)
const NOTHING = { matched: false, value: null }
assert.deepEqual(extractOutcome(nested, '$..*..*..*..*'), { matched: true, value: (nested as any).a.a.a.a })
for (const path of ['$..*..*..*..*..*..*.nope', '$..a..a..a..a..a..a..nope', `$..*${'["a,a"]'.repeat(60)}.nope`,
  `$${'["a,a"]'.repeat(60)}..nope`]) assert.deepEqual(extractOutcome(nested, path), NOTHING, path)
// "x"[0] is "x" again, so text can be gone through for ever too. (extractOutcome hides an all-quoted path's error.)
assert.deepEqual(firstMatch(['x'], `$${'["0,0"]'.repeat(60)}["q"]`), NOTHING)
console.log('ok   a path that repeats .. on a nested reply answers at once')

// What one step found nothing under, another may: each step keeps its own.
const own = [{ id: { data: [[{ name: -1 }]], '@type': false } }]
assert.deepEqual(extractOutcome(own, '$..*["*,id"]["0,0"]'), { matched: true, value: [{ name: -1 }] })
console.log('ok   each step keeps what it found nothing under')

// Real shapes: a match in a later part of the answer, past a part the path nearly fits.
const thread = (depth: number): object => (depth ? { id: depth, children: [thread(depth - 1), thread(depth - 1)] }
  : { id: 0 })
const forum = { comments: thread(14), extra: { children: { children: { children: { pinned: 'yes' } } } } }
assert.deepEqual(extractOutcome(forum, '$..children..children..children..pinned'), { matched: true, value: 'yes' })
assert.deepEqual(extractOutcome(forum, '$..*..*..*..nope'), NOTHING)
// The most numbers an 8 MB answer holds, looked through once and twice.
const long = { items: Array.from({ length: 4_000_000 }, () => 1), last: { found: 'yes' } }
assert.equal(extractOutcome(long, '$..found').value, 'yes')
for (const path of ['$..nope', '$..*..nope']) assert.deepEqual(extractOutcome(long, path), NOTHING, path)
console.log('ok   several .. over a long reply read all of it')

// With `^` (up one level) what a step finds depends on the way there, so every way is tried, up to the limit.
assert.deepEqual(extractOutcome(nested, '$..*..*..*..*..*["^b"].nope'), { ...NOTHING, error: PATH_TOO_WIDE })
console.log('ok   what is still too much stops with the reason')
