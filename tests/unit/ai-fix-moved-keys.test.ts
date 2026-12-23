// A key that AI fix this moved stays hidden the next time the model is asked (lib/http-config-key-memory.ts): every
// kind of key, put by a fix in every place a request has, most of them with no name or format that says key, is hidden
// there from the requests the form held before, and comes back as it was. And a new key typed where the old one was.
// Pure. Keys are built from pieces, so no key-shaped text is in this file.
import assert from 'node:assert/strict'
import keysModule, { type HelperConfig } from '../../server/src/lib/http-config-keys'
import memoryModule from '../../server/src/lib/http-config-key-memory'

const { hideKeys, putKeysBack } = keysModule, { knownKeys } = memoryModule
let failures = 0
function check(label: string, fn: () => void): void {
  try { fn(); console.log('ok  ', label) }
  catch (e) { failures++; console.log('FAIL', label, '\n ', (e as Error).message) }
}
const made = (...parts: string[]) => parts.join('')
const KEY = made('q7Zk', '29fLmX', '04tRbW8d'), NEW = made('Wp3', 'nY61', 'cVhJ5s0aE')
const isRef = (name: string) => ['apollo-key', 'Domain', 'secretword'].includes(name)
const base: HelperConfig =
  { method: 'GET', endpointUrl: 'https://api.acme.com/v1', queryParams: [], headers: [], body: '' }
const header = (key: string, value: string) => ({ headers: [{ key, value }] })
const param = (key: string, value: string) => ({ queryParams: [{ key, value }] })
const encoded = encodeURIComponent

// Where the person had the key, and the texts that give it away, however written.
const odd = made('aB3+', 'x&y=', '"q/9 ü'), long = made(KEY, NEW).repeat(20)
const from: Array<[string, Partial<HelperConfig>, string[]]> = [
  ['a Bearer header', header('Authorization', `Bearer ${KEY}`), [KEY]],
  ['a parameter', param('api_key', encoded(odd)), ['aB3', 'x&y', 'x%26y']],
  ['a header with odd characters', header('X-Api-Key', odd), ['aB3', 'x&y', 'x%26y']],
  ['a JSON body', { body: JSON.stringify({ password: odd }) }, ['aB3', 'x&y', 'x%26y']],
  ['a password of letters only', header('X-Api-Key', 'MyPassWord'), ['MyPassWord']],
  ['one that ends like something encoded', header('X-Api-Key', `${KEY}%2`), [KEY]],
  ['one that is a word', header('X-Api-Key', 'marzipan'), ['marzipan']],
  ['a very long one', header('X-Api-Key', long), [KEY, NEW]],
  ['a user and password in the address', { endpointUrl: `https://me:${KEY}@api.acme.com/v1` }, [KEY]],
  ['a key alone before the @', { endpointUrl: `https://${KEY}:@api.acme.com/v1` }, [KEY]],
  ['one next to a column', header('X-Api-Key', `{{Domain}}-${KEY}`), [KEY]],
]
// Where the fix puts it ([KEY_1]).
const to: Array<[string, Partial<HelperConfig>]> = [
  ['a header by any name', header('X-Trace', '[KEY_1]')],
  ['after a word', header('X-Trace', 'Token [KEY_1]')],
  ['with more around it', header('X-Trace', 'v1;[KEY_1];end')],
  ['a header\'s name', header('[KEY_1]', '1')],
  ['a parameter', param('q', '[KEY_1]')],
  ['a parameter\'s name', param('[KEY_1]', '')],
  ['the address\'s query', { endpointUrl: 'https://api.acme.com/v1?q=[KEY_1]&n={{Domain}}' }],
  ['after its #', { endpointUrl: 'https://api.acme.com/v1#[KEY_1]' }],
  ['a part of the path', { endpointUrl: 'https://api.acme.com/v1/[KEY_1]/users' }],
  ['glued to letters', { endpointUrl: 'https://api.acme.com/bot[KEY_1]/get' }],
  ['a piece of one', { endpointUrl: 'https://api.acme.com/u-[KEY_1].json?x=/apollo-key' }],
  ['a JSON field', { body: '{"q": "[KEY_1]", "n": "{{Domain}}"}' }],
  ['a list in one', { body: '{"q": ["a", "[KEY_1]"]}' }],
  ['a query written as text', { body: '{"query": "{ me(id: \\"[KEY_1]\\") { ok } }"}' }],
  ['a pair in one', { body: '{"headers": [{"name": "X-Trace", "value": "[KEY_1]"}]}' }],
  ['a form body', { body: 'a=1&q=[KEY_1]' }],
  ['an element', { body: '<a><trace>[KEY_1]</trace></a>' }],
  ['a line of text', { body: 'trace [KEY_1] end' }],
  ['two places', { ...header('X-Trace', '[KEY_1]'), ...param('q', '[KEY_1]') }],
]
const shownOf = (c: HelperConfig, earlier: unknown[]) => hideKeys(c, isRef, knownKeys(earlier, isRef))
const leaks = (c: HelperConfig, texts: string[]) => {
  const text = [c.endpointUrl, c.body, ...[...c.headers ?? [], ...c.queryParams ?? []].flatMap(p => [p.key, p.value])]
    .join('\n')
  return texts.find(t => text.includes(t))
}

check(`${from.length} kinds of key, moved to ${to.length} places: hidden the next time, and back as it was`, () => {
  const wrong: string[] = []
  for (const [had, before, texts] of from) for (const [place, after] of to) {
    const asked = { ...base, ...before }
    const fixed = putKeysBack({ ...base, ...after }, hideKeys(asked, isRef).keys, true).config
    if (!leaks(fixed, texts)) { wrong.push(`${had} -> ${place}: the fix has no key`); continue }
    for (const earlier of [[asked], [asked, fixed]]) {
      const { config: shown, keys } = shownOf(fixed, earlier)
      if (leaks(shown, texts)) wrong.push(`${had} -> ${place}: shown ${JSON.stringify(shown).slice(0, 200)}`)
      try { assert.deepEqual(putKeysBack(shown, keys, true).config, fixed) }
      catch { wrong.push(`${had} -> ${place}: not back as it was`) }
      if (leaks(putKeysBack(shown, keys, false).config, texts)) wrong.push(`${had} -> ${place}: goes elsewhere`)
    }
  }
  assert.deepEqual(wrong.slice(0, 8), [], `${wrong.length} wrong`)
})
check('moved on by a second fix, and a third, it is still known', () => {
  let form: HelperConfig = { ...base, ...header('Authorization', `Bearer ${KEY}`) }
  const earlier: HelperConfig[] = []
  for (const [place, after] of [...to, ...to.slice().reverse()]) {
    const { config: shown, keys } = shownOf(form, earlier)
    assert.equal(leaks(shown, [KEY]), undefined, `shown before: ${place}`)
    earlier.push(form)
    // Another text can be hidden too, and have the first number: "a", where "q" held the key before.
    const mine = [...keys].find(([, key]) => key.plain === KEY)
    assert.ok(mine, `no stand-in for the key before: ${place}, only ${JSON.stringify([...keys])}`)
    const answer = JSON.parse(JSON.stringify({ ...base, ...after }).split('[KEY_1]').join(mine[0]))
    form = putKeysBack(answer as HelperConfig, keys, true).config
    assert.ok(leaks(form, [KEY]), `not put in: ${place}`)
  }
})
check('a new key typed where the last fix put one, or left a place for one, is hidden', () => {
  const asked = { ...base, ...header('Authorization', `Bearer ${KEY}`) }
  for (const [place, at] of [['header', (k: string) => header('X-Trace', k)],
    ['parameter', (k: string) => param('q', k)],
    ['address', (k: string) => ({ endpointUrl: `https://api.acme.com/v1?n=1&q=${k}` })],
    ['JSON', (k: string) => ({ body: `{"n": "1", "q": "${k}"}` })], ['form', (k: string) => ({ body: `n=1&q=${k}` })],
    ['no quotes', (k: string) => ({ body: `{n: 1, 'q': '${k}'}` })]] as const) {
    for (const old of [KEY, 'YOUR_API_KEY', '<your key>', ...(place === 'header' ? [`Token ${KEY}`] : [])]) {
      const now = { ...base, ...at(NEW) }
      const { config: shown, keys } = shownOf(now, [asked, { ...base, ...at(old) }])
      assert.equal(leaks(shown, [NEW]), undefined, `${place}, after ${old}: ${JSON.stringify(shown)}`)
      assert.deepEqual(putKeysBack(shown, keys, true).config, now)
    }
  }
})
check('a reference, the host and plain values stay as they are', () => {
  const asked = { ...base, ...header('X-Api-Key', 'secretword'), ...param('password', 'acmecorp') }
  const now = { ...base, endpointUrl: 'https://api.acmecorp.com/{{secretword}}/v1?a=/secretword&n=5',
    headers: [{ key: 'Accept', value: 'application/vnd.acme.v3+json' }, { key: 'X-Trace', value: '{{ secretword }}' }],
    body: '{"model": "acme/acme-4o-mini", "note": "{{Domain}}", "api_key": "{{apollo-key}}"}' }
  const { config: shown, keys } = shownOf(now, [asked, { ...base, ...header('X-Trace', 'secretword') }])
  assert.deepEqual(shown, now); assert.equal(keys.size, 0)
})
check('nothing is remembered from a form that held no key, or from what is no request', () => {
  for (const earlier of [undefined, null, 'x', {}, [null, 5, 'x', [], { headers: {}, body: 7 }], [base]]) {
    const { keys, names } = knownKeys(earlier, isRef)
    assert.deepEqual([keys, [...names]], [[], []])
  }
})
check('long requests are read quickly, whatever they hold', () => {
  const start = performance.now()
  for (const c of [' ', '"', ':', '=', '/', 'a', '{{a}}', 'a:', '[KEY_1]', `${KEY} `, 'your_', '/v']) {
    const form = { ...base, ...header('X-Api-Key', KEY), body: c.repeat(20_000) }
    shownOf(form, Array.from({ length: 10 }, (_, i) => ({ ...form, method: `M${i}` })))
  }
  const ms = performance.now() - start
  assert.ok(ms < 10_000, `${Math.round(ms)} ms`)
  console.log(`     ${Math.round(ms)} ms`)
})
if (failures > 0) { console.error(`${failures} ai-fix-moved-keys check(s) failed`); process.exit(1) }
