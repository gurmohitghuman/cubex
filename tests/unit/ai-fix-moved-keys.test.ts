// A key that AI fix this moved stays hidden the next time the model is asked (lib/http-config-key-memory.ts): every
// kind of key, put by a fix in every place a request has, most of them with no name or format that says key, is hidden
// there from the requests the form held before, and comes back as it was. And a new key typed where the old one was.
// Pure. Keys are built from pieces, so no key-shaped text is in this file.
import assert from 'node:assert/strict'
import keysModule, { type HelperConfig } from '../../server/src/lib/http-config-keys'
import memoryModule from '../../server/src/lib/http-config-key-memory'
import writingsModule from '../../server/src/lib/http-config-key-writings'
import echoModule from '../../server/src/lib/http-config-key-echo'
import spotsModule from '../../server/src/lib/http-config-key-spots'

const { hideKeys, putKeysBack } = keysModule, { hideKnownKeys } = memoryModule
const { joinSpans, keyFinder } = writingsModule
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

const { hideEchoes } = echoModule
const found = (key: string, text: string) => {
  const finder = keyFinder()
  finder.add(key)
  return joinSpans(finder.find(text).map(({ a, b }) => [a, b]))
}

// Where the person had the key, and the texts that give it away, however written.
const odd = made('aB3+', 'x&y=', '"q/9 ü'), long = made(KEY, NEW).repeat(20)
const from: Array<[string, Partial<HelperConfig>, string[]]> = [
  ['a Bearer header', header('Authorization', `Bearer ${KEY}`), [KEY]],
  ['a parameter', param('api_key', encoded(odd)), ['aB3', 'x&y', 'x%26y']],
  ['a header with odd characters', header('X-Api-Key', odd), ['aB3', 'x&y', 'x%26y']],
  ['a JSON body', { body: JSON.stringify({ password: odd }) }, ['aB3', 'x&y', 'x%26y']],
  ['a password of letters only', header('X-Api-Key', 'MyPassWord'), ['MyPassWord']],
  ['one that ends like something encoded', header('X-Api-Key', `${KEY}%2`), [KEY]],
  ['one with what ends or splits an address', param('api_key', 'ab12#cd34&ef56?gh78'), ['cd34', 'ef56', 'gh78']],
  ['such a one in a form body', { body: 'api_key=ab12#cd34?gh78&n=1' }, ['cd34', 'gh78']],
  ['a password with a / in the address', { endpointUrl: `https://me:12/${KEY}#x9@api.acme.com/v1` }, [KEY]],
  ['the shortest that is looked for', header('X-Api-Key', 'ab12cd'), ['ab12cd']],
  ['one that is a word', header('X-Api-Key', 'marzipan'), ['marzipan']],
  ['a very long one', header('X-Api-Key', long), [KEY, NEW]],
  ['one of several lines', { body: JSON.stringify({ private_key: `BEGIN\n${KEY}\r\n\t${NEW}\nEND` }) }, [KEY, NEW]],
  ['one with backslashes', header('X-Api-Key', `\\\\${KEY}\\\\\\"${NEW}\\`), [KEY, NEW]],
  ['a very long one with odd characters', header('X-Api-Key', `${odd}${KEY}\\`.repeat(30)), [KEY, 'aB3']],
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
  ['its name in brackets', param('filter[trace]', '[KEY_1]')],
  ['in other braces', header('X-Trace', '{{v [KEY_1]}}')],
  ['after a backslash', { endpointUrl: 'https://api.acme.com\\[KEY_1]/v1' }],
  ['a list in one', { body: '{"q": ["a", "[KEY_1]"]}' }],
  ['a query written as text', { body: '{"query": "{ me(id: \\"[KEY_1]\\") { ok } }"}' }],
  ['a pair in one', { body: '{"headers": [{"name": "X-Trace", "value": "[KEY_1]"}]}' }],
  ['a form body', { body: 'a=1&q=[KEY_1]' }],
  ['an element', { body: '<a><trace>[KEY_1]</trace></a>' }],
  ['a line of text', { body: 'trace [KEY_1] end' }],
  ['two places', { ...header('X-Trace', '[KEY_1]'), ...param('q', '[KEY_1]') }],
]
const shownOf = (c: HelperConfig, earlier: unknown) => hideKnownKeys(c, earlier, isRef)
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
  // Not in braces: there the key is all that is in them, and moves on with them.
  for (const [place, after] of [...to, ...to.slice().reverse()].filter(([p]) => p !== 'in other braces')) {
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
    ['no quotes', (k: string) => ({ body: `{n: 1, 'q': '${k}'}` })], ['brackets', (k: string) => param('f[a]', k)],
    // Around a {{column}}, as the form does.
    ['encoded value', (k: string) =>
      param('q', k.split(/(\{\{.*?\}\})/).map((t, i) => (i % 2 ? t : encoded(t))).join(''))],
    ['encoded brackets', (k: string) => ({ endpointUrl: `https://api.acme.com/v1?f%5Ba%5D=${k}` })],
    ['element', (k: string) => ({ body: `<a><trace>${k}</trace></a>` })],
    ['pair', (k: string) => ({ body: `{"headers": [{"name": "X-Trace", "value": "${k}"}]}` })],
    ['parameter named value', (k: string) => param('value', k)],
    ['header named Name', (k: string) => header('Name', k)],
    ['value alone', (k: string) => ({ body: `{"value": "${k}"}` })], ['no letters', (k: string) => param('_', k)],
    ['other letters', (k: string) => ({ body: `{"ключ": "${k}"}` })],
    ['one letter', (k: string) => ({ body: `<k>${k}</k>` })],
    ['on its own line', (k: string) => ({ body: `<trace>\n  ${k}\n</trace>` })],
    ['list', (k: string) => ({ body: `{"q": ["${k}"]}` })],
    ['multipart', (k: string) => ({ body: `--x\r\nContent-Disposition: form-data; name="q1"\r\n\r\n${k}\r\n--x--` })],
    ['whole header in the name box', (k: string) => header(`X-Trace: ${k}`, '')]] as const) {
    const more = /^(?:header|encoded value)$/.test(place) ? [
      `Token ${KEY}`, `Api Token ${KEY}`, `Bearer ${KEY}`, 'Token YOUR_API_KEY',
      `OAuth2 ${KEY}`, `v1 ${KEY}`, `key=${KEY}`, 'OAuth2 YOUR_API_KEY',
      `{{Domain}}${KEY}`, `{{ Domain }}${KEY}-{{Domain}}`] : []
    if (!/element|multipart|no quotes|one letter|own line/.test(place)) more.push('<your key>')
    for (const old of [KEY, 'YOUR_API_KEY', ...more]) {
      const now = { ...base, ...at(NEW) }
      const { config: shown, keys } = shownOf(now, [asked, { ...base, ...at(old) }])
      assert.equal(leaks(shown, [NEW]), undefined, `${place}, after ${old}: ${JSON.stringify(shown)}`)
      assert.deepEqual(putKeysBack(shown, keys, true).config, now)
    }
  }
})
check('a new key that has the old one in it is hidden whole, where it was and anywhere else', () => {
  const cut = KEY.slice(0, 9), rest = KEY.slice(9)
  const earlier = [header('X-Api-Key', cut), header('X-Trace', cut)].map(h => ({ ...base, ...h }))
  for (const now of [header('X-Trace', KEY), header('X-Trace', `Token ${KEY}`), header('X-Other', KEY),
    { endpointUrl: `https://api.acme.com/v1/${KEY}/users` }, { body: `note ${KEY}.` }]) {
    const { config: shown } = shownOf({ ...base, ...now }, earlier)
    assert.equal(leaks(shown, [cut, rest]), undefined, JSON.stringify(shown))
  }
  for (const more of ['!9x', '-9x', '.9x']) {
    const { config: shown } = shownOf({ ...base, ...header('X-Trace', cut + more) }, earlier)
    assert.deepEqual(shown.headers, [{ key: 'X-Trace', value: '[KEY_1]' }], more)
  }
  for (const value of [`${cut}:${NEW}`, `${NEW}:${cut}`, `${cut} ${NEW}`]) {
    const { config: shown } = shownOf({ ...base, ...header('X-Trace', value) }, earlier)
    assert.equal(leaks(shown, [NEW, cut]), undefined, `an id and a secret: ${JSON.stringify(shown)}`)
  }
  assert.deepEqual(shownOf({ ...base, ...header('X-Trace', `Bearer ${cut}`) }, earlier).config.headers,
    [{ key: 'X-Trace', value: 'Bearer [KEY_1]' }], 'a word before it can be taken out')
  assert.deepEqual(shownOf({ ...base, ...header('X-Trace', `Token ${NEW}`) }, earlier).config.headers,
    [{ key: 'X-Trace', value: 'Token [KEY_1]' }], 'before a new one too')
  assert.deepEqual(shownOf({ ...base, ...header('X-Trace', `v1;${cut};end`) }, earlier).config.headers,
    [{ key: 'X-Trace', value: 'v1;[KEY_1];end' }], 'what is apart from it stays readable')
})
check('a short key, too common a text to look for, is known where it is the whole value; a new one there too', () => {
  const asked = { ...base, ...header('X-Api-Key', 'a7k2') }
  const at = [(k: string) => header('X-Trace', k), (k: string) => header('X-Trace', `Token ${k}`),
    (k: string) => param('q', k), (k: string) => ({ body: `{"q": "${k}"}` }), (k: string) => ({ body: `n=1&q=${k}` })]
  for (const put of at) for (const old of ['a7k2', NEW]) {
    const [fixed, now] = [{ ...base, ...put(old) }, { ...base, ...put('zz9pq') }]
    if (old === 'a7k2') assert.equal(leaks(shownOf(fixed, [asked]).config, [old]), undefined, JSON.stringify(fixed))
    const earlier = [asked, { ...base, ...header('X-Api-Key', NEW) }, fixed]
    assert.equal(leaks(shownOf(now, earlier).config, ['zz9pq']), undefined, JSON.stringify(now))
  }
  const digits = { ...base, body: '{"q": 48213, "n": 10}' }
  assert.equal(shownOf(digits, [{ ...base, ...header('X-Api-Key', '48213') }]).config.body, '{"q": [KEY_1], "n": 10}')
  const plain = { ...base, endpointUrl: 'https://api.acme.com/a7k2/v1', body: '{"id": "a7k2b", "n": "1"}' }
  assert.deepEqual(shownOf(plain, [asked]).config, plain)
})
check('a key in two places of one request is hidden in both, the first time too, whatever their order', () => {
  const [a, b] = [{ key: 'X-Api-Key', value: KEY }, { key: 'X-Trace', value: `Token ${KEY}` }]
  for (const headers of [[a, b], [b, a]]) {
    const { config: shown } = shownOf({ ...base, headers, body: `{"q": "${KEY}"}` }, undefined)
    assert.equal(leaks(shown, [KEY]), undefined, JSON.stringify(shown))
  }
})
check('what was hidden once is hidden every time after, as the list of requests grows', () => {
  // Each asked about, then held: the key moves on, is typed anew, and the first request comes back in the end.
  const forms = [header('X-Api-Key', KEY), header('X-Trace', KEY), header('X-Trace', NEW), param('q', NEW),
    param('q', long), { body: `{"z": "${long}"}` }, header('X-Trace', NEW), header('X-Api-Key', KEY)]
    .map(f => ({ ...base, ...f }))
  const held: HelperConfig[] = [], hidden = new Set<string>()
  for (const form of forms) {
    const { config: shown, keys } = shownOf(form, held)
    for (const { plain } of keys.values()) hidden.add(plain)
    assert.equal(leaks(shown, [...hidden]), undefined, JSON.stringify(shown))
    if (!held.some(h => JSON.stringify(h) === JSON.stringify(form))) held.push(form)
  }
  assert.deepEqual([...hidden], [KEY, NEW, long])
  // Two that differ in capitals only are two.
  const [upper, small] = [NEW.toUpperCase(), NEW.toLowerCase()].map(k => ({ ...base, ...header('X-Api-Key', k) }))
  assert.equal(shownOf(base, [upper, small]).old.length, 2)
  const [first, ...rest] = held
  assert.equal(leaks(shownOf(forms[2], [...rest, first]).config, [NEW]), undefined, 'and in another order')
  // And every one of them, wherever it is now.
  for (const plain of hidden) {
    assert.equal(leaks(shownOf({ ...base, body: `x ${plain} y` }, held).config, [plain]), undefined)
  }
})
check('a key is found in every writing: as it is, encoded once or twice, in JSON once or twice, in HTML', () => {
  const json = (t: string) => JSON.stringify(t).slice(1, -1)
  const html = (t: string) => t.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
  const unit = (c: string) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  const ascii = (t: string) => json(t).replace(/[^\x20-\x7E]/g, unit)
  const lower = (t: string) => encoded(t).replace(/%../g, c => c.toLowerCase())
  for (const key of [odd, long, `${KEY}%2`, '\\\\ab12cd\\\\\\"x\ty', `a\u{1F600}b${KEY}`, `${odd}\n`.repeat(90),
    'a\\\nb12345', `${KEY}\\`, `=${KEY}`]) {
    for (const [name, way] of Object.entries({ asIs: (t: string) => t, encoded, lower, json, html, ascii,
      twice: (t: string) => encoded(encoded(t)), jsonTwice: (t: string) => json(json(t)),
      thrice: (t: string) => json(encoded(json(encoded(t)))),
      deep: (t: string) => encoded(html(t)).replace(/%/g, '\\\\u0025'),
      both: (t: string) => json(encoded(t)) })) {
      const text = `x=${way(key)}; y`
      const label = `${name}: ${JSON.stringify(key).slice(0, 60)}`
      assert.deepEqual(found(key, text), [[2, 2 + way(key).length]], label)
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
  const pairs = { ...base, body: '{"headers": [{"name": "Accept", "value": "text/plain"}]}' }
  const pair = { ...base, body: `{"headers": [{"name": "X-Trace", "value": "${KEY}"}]}` }
  assert.deepEqual(shownOf(pairs, [{ ...base, ...header('X-Api-Key', KEY) }, pair]).config, pairs)
})
check('many keys are known as well as a few', () => {
  const many = Array.from({ length: 60 }, (_, i) => `k${i}Z${(i * 7919 + 40_000).toString(36)}q`)
  const asked = { ...base, headers: many.map((k, i) => ({ key: `X-Api-Key-${i}`, value: k })) }
  const now = { ...base, body: many.map(k => encoded(`<${k}>`)).join(' ') }
  assert.equal(leaks(shownOf(now, [asked]).config, many), undefined)
  // Alike at the start, each as long as another or not.
  const alike = Array.from({ length: 40 }, (_, i) => `alike-${'x'.repeat(i % 7)}${i}z`)
  const both = { ...base, headers: alike.map((k, i) => ({ key: `X-Api-Key-${i}`, value: k })) }
  assert.equal(leaks(shownOf({ ...base, body: alike.join(' ') }, [both]).config, alike), undefined)
})
check('a sign-in is known in base64 too, and its password alone', () => {
  const asked = { ...base, endpointUrl: `https://me:${KEY}@api.acme.com/v1` }
  for (const [value, had] of [[Buffer.from(`me:${KEY}`).toString('base64'), asked], [KEY, asked],
    [KEY, { ...base, ...header('X-Auth', `me:${KEY}`) }],
    [`me:${KEY}`, { ...base, endpointUrl: `https://me:${KEY}%3A@api.acme.com/v1` }]] as const) {
    assert.deepEqual(shownOf({ ...base, body: `x ${value} y` }, [had]).config.body, 'x [KEY_1] y')
  }
})
check('a column whose name holds a key, or reads like one, is still that column', () => {
  const isColumn = (name: string) => ['Token: Prod x', 'a&token=abc12345', `my ${KEY}`].includes(name)
  for (const part of [header('X-Env', '{{Token: Prod x}}'), param('q', '{{Token: Prod x}}'),
    { endpointUrl: 'https://api.acme.com/v1?q={{a&token=abc12345}}' }, { body: '{"q": "{{Token: Prod x}}"}' },
    header('X-Env', `{{my ${KEY}}}`)]) {
    const now = { ...base, ...part }, { config: shown, keys } = hideKnownKeys(now,
      [{ ...base, ...header('X-Api-Key', KEY) }], isColumn)
    assert.deepEqual(shown, now)
    assert.deepEqual(putKeysBack(shown, keys, true).config, now)
  }
  // In braces that are no reference, all of it is hidden, and it comes back with them.
  const typed = { ...base, ...header('X-Env', `{{v ${KEY}}}`) }
  const { config: shown, keys } = shownOf(typed, [{ ...base, ...header('X-Api-Key', KEY) }])
  assert.deepEqual([shown.headers![0].value, putKeysBack(shown, keys, true).config], ['[KEY_1]', typed])
})
check('a key next to a column is hidden up to it, the first time and once moved; the column stays', () => {
  const isColumn = (name: string) => ['Full Name', 'Domain'].includes(name)
  const known = [{ ...base, ...header('X-Api-Key', KEY) }]
  for (const text of [`token=${KEY}-{{Full Name}}`, `token={{Full Name}}${KEY}`,
    `token={{ Domain }}${KEY}{{Full Name}}`,
    `https://cb.co/?token=${KEY}{{Full Name}}`, `Bearer ${KEY}{{Full Name}}`, `api_key: ${KEY}/{{ Domain }}`]) {
    for (const part of [header('X-Callback', text), { body: `{"q": "${text}"}` }, { body: `note ${text}` },
      param('q', text), { endpointUrl: `https://api.acme.com/${text.replace(/^.*\?/, '').replace(': ', '=')}` }]) {
      for (const earlier of [[], known]) {
        const now = { ...base, ...part }, { config: shown, keys } = hideKnownKeys(now, earlier, isColumn)
        assert.equal(leaks(shown, [KEY]), undefined, JSON.stringify(shown))
        // Hidden with the key or left as it is, never in part.
        assert.ok(!/[{}]{2}/.test([shown.endpointUrl, shown.body!.replace(/^\{|\}$/g, ''), ...[...shown.headers!,
          ...shown.queryParams!].map(p => p.value)].join(' ').replace(/\{\{ ?(?:Full Name|Domain) ?\}\}/g, '')),
        JSON.stringify(shown))
        assert.deepEqual(putKeysBack(shown, keys, true).config, now)
      }
    }
  }
})
check('a column alone under a key\'s name stays readable, whatever its name is, the first time and after a key', () => {
  const names = ['Full Name', 'A b', 'Token: Prod x', 'R&D Team', 'It\'s "x", 1']
  const texts = names.flatMap(n => [`{{${n}}}`, `{{ ${n} }}`, `Bearer {{${n}}}`, `{{${n}}}:{{Domain}}`])
  for (const text of texts) {
    for (const part of [header('Authorization', text), header('X-Api-Key', text), header('X-Trace', text),
      param('token', text), { endpointUrl: `https://api.acme.com/v1?api_key=${text}` },
      { body: `{"token": "${text}"}` },
      { body: `token=${text}&n=1` }, { body: `<token>${text}</token>` }, { body: `token: ${text}` },
      { body: `{"token": ${text}}` }]) {
      const now = { ...base, ...part }
      for (const earlier of [[], [{ ...base, ...header('X-Trace', KEY) }, { ...base, ...header('X-Api-Key', KEY) }]]) {
        const { config: shown, keys } = hideKnownKeys(now, earlier, n => [...names, 'Domain'].includes(n))
        assert.deepEqual([shown, keys.size], [now, 0])
      }
    }
  }
})
check('a key in the path is hidden when a header holds an address made of it', () => {
  const both = { ...base, ...header('X-Trace', `https://${KEY}`), endpointUrl: `https://api.acme.com/v1/${KEY}/users` }
  const asked = { ...base, ...header('X-Api-Key', KEY) }
  for (const earlier of [[asked], [asked, both]]) {
    assert.equal(shownOf(both, earlier).config.endpointUrl, 'https://api.acme.com/v1/[KEY_1]/users')
  }
})
check('a key in braces that are no column is hidden, however it looks; a column that is gone stays readable', () => {
  for (const key of [KEY, 'ab12-x9q', 'marzipan']) {
    for (const text of [`{{token: ${key}}}`, `{{ api_key=${key} }}`, `={{ 'Bearer ${key}' }}`, `{{Bearer ${key}}}`]) {
      for (const part of [{ body: `{"auth": "${text}"}` }, { body: `a=${text}&b=1` }, { body: `<a>${text}</a>` },
        header('X-Trace', text), param('q', text), { endpointUrl: `https://api.acme.com/v1/${text}/x?q=${text}` }]) {
        const now = { ...base, ...part }, { config: shown, keys } = hideKnownKeys(now, [], isRef)
        assert.ok(!JSON.stringify(shown).includes(key), JSON.stringify(shown))
        assert.deepEqual(putKeysBack(shown, keys, true).config, now)
      }
    }
  }
  const places = (text: string) => [header('X-Api-Key', text), header('Authorization', `Bearer ${text}`),
    header('X-Trace', `Bearer ${text}`), param('token', text), { body: `{"token": "${text}"}` },
    { endpointUrl: `https://api.acme.com/v1?api_key=${text}` }]
  for (const part of places(`{{my ${KEY}}}`)) {
    assert.ok(!JSON.stringify(shownOf({ ...base, ...part }, []).config).includes(KEY), JSON.stringify(part))
  }
  const fields = { ...base, body: `x={{p=50%&q=token%3D${KEY}}}&n=2` } // "50%" can't be decoded, the next field can
  assert.ok(!shownOf(fields, []).config.body!.includes(KEY))
  for (const part of places('{{Old Name}}')) {
    assert.deepEqual(shownOf({ ...base, ...part }, []).config, { ...base, ...part })
  }
})
check('the last check, on all that is sent: a key anywhere in it is seen, whatever part it is in', () => {
  const { shows } = hideKnownKeys({ ...base, ...header('X-Api-Key', KEY), ...param('password', 'headers') },
    [{ ...base, ...header('X-Api-Key', NEW) }], name => name === `my ${KEY}`)
  const sign = { endpointUrl: `https://me:${KEY}@api.acme.com/v1` }, query = { endpointUrl: `https://a.co?q=${KEY}` }
  for (const text of [KEY, `bot${KEY}x`, JSON.stringify({ a: `"${KEY}` }), encoded(`/${NEW}/`)]) {
    for (const message of [{ goal: text }, { errorSamples: text }, { currentConfig: { ...base, body: text } },
      { currentConfig: { ...base, ...header('X-Trace', text) } }, { currentConfig: { ...base, method: text } },
      { currentConfig: { ...base, endpointUrl: `https://api.acme.com/${text}` } }]) {
      assert.ok(shows(message), JSON.stringify(message))
    }
  }
  assert.ok(shows({ currentConfig: sign }) && shows({ currentConfig: query }))
  for (const goal of ['[KEY_1]', KEY.slice(0, 9), `{{my ${KEY}}}`, '']) assert.ok(!shows({ goal }), goal)
})
check('the last check lets go a "key" that is an id: in the website\'s name, the mapping or a reference', () => {
  const mapped = (jsonPath: string) => ({ responseMapping: [{ jsonPath, columnName: 'x' }] })
  const requests: Array<[Partial<HelperConfig>, unknown[]?]> = [
    [{ body: '{"filters": [{"key": "revenue_2024"}]}', ...mapped('$.data.revenue_2024') }],
    [{ body: '{"issue_key": "PROJ-1234"}', ...mapped('$.issues["PROJ-1234"].status') }],
    [{ ...param('key', KEY), ...mapped(`$.${KEY}.name`) }],
    [{ ...header('X-Tenant-Key', 'acme-prod-01'), endpointUrl: 'https://acme-prod-01.vendor.com/v1' }],
    [{ ...param('app_id', 'ABCD1234EF'), endpointUrl: 'https://ABCD1234EF-dsn.vendor.net/1/indexes' }],
    [header('X-Api-Key', '/apollo-key-2'), [{ ...base, ...header('X-Api-Key', 'apollo-key-2') }]],
    [header('X-Api-Key', '{{apollo-key-2}}'), [{ ...base, ...header('X-Api-Key', 'apollo-key-2') }]],
  ]
  for (const [now, earlier] of requests) {
    const { config: currentConfig, shows } = hideKnownKeys({ ...base, ...now }, earlier, n => n === 'apollo-key-2')
    assert.ok(!shows({ currentConfig }), JSON.stringify(currentConfig))
  }
})
check('a key next to a column whose name has a & in it, and two of them glued together', () => {
  const isColumn = (name: string) => ['R&D Team', 'Full Name'].includes(name)
  const parts = Array.from({ length: 40 }, (_, i) => `${KEY}${i}`).join('') // as long as a JWT, no part twice
  for (const part of [{ body: `n=1&token=${KEY}{{R&D Team}}` }, { body: `n=1&token={{R&D Team}}${KEY}` },
    { body: `Bearer {{Full Name}}${parts}` }, { body: `n token={{Full Name}}${parts}` },
    { endpointUrl: `https://a.co/v1?token=${KEY}{{R&D Team}}` },
    param('q', `/token/${NEW}%2B7/token/${KEY}={{Full Name}}`),
    { body: `Bearer ${NEW}{{Full Name}}:Bearer ${KEY}` }, { endpointUrl: `https://a.co/token/${KEY}{{Full Name}}` }]) {
    const now = { ...base, ...part }, { config: shown, keys } = hideKnownKeys(now, [], isColumn)
    assert.equal(leaks(shown, [KEY, NEW]), undefined, JSON.stringify(shown))
    assert.deepEqual(putKeysBack(shown, keys, true).config, now)
  }
})
check('a key moved again is the same key, however it was escaped where it was', () => {
  const json = (t: string) => JSON.stringify(t).slice(1, -1)
  for (const key of [`${KEY}\\`, `${KEY}\\\\\\`, `${KEY}%5C`, `${KEY}%255C%5C`, KEY]) {
    const first = { ...base, ...header('X-Api-Key', key) }
    const second = { ...base, body: `{"query": "${json(`{ me(id: "${json(key)}") }`)}"}` }
    const { config: shown, keys } = shownOf(second, [first])
    assert.equal(leaks(shown, [KEY]), undefined)
    const moved = putKeysBack({ ...base, ...header('X-Other', '[KEY_1]') }, keys, true).config
    assert.deepEqual(moved.headers, [{ key: 'X-Other', value: key }])
  }
})
check('an error: the longest key it repeats is hidden whole, and one next to a % too', () => {
  const pair = (plain: string) => ({ plain, raw: {} })
  assert.equal(hideEchoes(`bad ${KEY} and ${KEY.slice(0, 9)}`,
    [['[KEY_1]', pair(KEY.slice(0, 9))], ['YOUR_API_KEY', pair(KEY)]]), 'bad YOUR_API_KEY and [KEY_1]')
  const typed = { plain: `${KEY}\\`, raw: { row: `${KEY}%5C`, json: `${KEY}\\\\` } }
  for (const end of ['\\', '\\\\', '%5C', '%255C']) {
    assert.equal(hideEchoes(`bad ${KEY}${end} here`, [['[KEY_1]', typed]]), 'bad [KEY_1] here', end)
  }
  assert.equal(hideEchoes('100%aC4%2b7d5AE', [['[KEY_1]', pair('aC4+7d5AE')]]), '100%[KEY_1]')
})
check('a stand-in the model put in braces with more text is put back without them', () => {
  const { keys } = hideKeys({ ...base, ...header('X-Api-Key', 'a&b#c12345') }, isRef)
  const back = (value: string) =>
    putKeysBack({ ...base, ...param('q', value) }, keys, true).config.queryParams![0].value
  assert.equal(back('{{v [KEY_1]}}'), `v ${encoded('a&b#c12345')}`)
  assert.equal(back('{{Domain}}[KEY_1]{{ [KEY_1] }}'), `{{Domain}}${encoded('a&b#c12345').repeat(2)}`)
})
check('with no earlier request, or what is none, a request is read as it always was', () => {
  for (const earlier of [undefined, null, 'x', {}, [null, 5, 'x', [], { headers: {}, body: 7 }], [base]]) {
    for (const [, before] of from) {
      const asked = { ...base, ...before }
      const { config: shown, keys, old } = shownOf(asked, earlier)
      assert.deepEqual([{ config: shown, keys }, old], [hideKeys(asked, isRef), []])
    }
  }
})
check('a value of 9 MB in one piece is read, and doesn\'t run out of stack', () => {
  const { pairSpots, textSpots } = spotsModule, piece = 'x'.repeat(9_000_000)
  assert.deepEqual(pairSpots(`token=${piece}`, { isRef }), [[6, 9_000_006]])
  assert.deepEqual(textSpots(`token: ${piece}`, { isRef }), [[7, 9_000_007]])
})
check('long requests are read quickly, whatever they hold', () => {
  const start = performance.now()
  const slow: string[] = []
  // Keys made of what a pattern repeats, and bodies full of it.
  const runs = ['\\', '%25', '&amp;', '"', ' ', '\n', '%', '\\u005c', '&#0', 'a']
  for (const key of [KEY, ...runs.map(r => `${r.repeat(60)}z1z1z1`), ...runs.map(r => `z1z1z1${r.repeat(60)}`),
    `${'\\"'.repeat(100)}z1`]) {
    for (const c of [...runs, ':', '=', '/', '{{a}}', 'a:', `${KEY} `, 'your_', '\\"', 'z1z1z1\\', 'z1z1z1%25']) {
      const at = performance.now()
      // The key's letters at the end: a text without them is passed by.
      const [form, text] = [{ ...base, ...header('X-Api-Key', key) }, `${c.repeat(2_000)}z1z1z1${KEY}`]
      shownOf({ ...form, body: text }, [{ ...form, body: `{"q": "${text}"}` }])
      const ms = performance.now() - at
      // Some 20 ms on a free Mac; with a pattern made from the key, some of these took minutes.
      if (ms > 3_000) slow.push(`${JSON.stringify(key).slice(0, 20)} in ${JSON.stringify(c)}: ${Math.round(ms)} ms`)
    }
  }
  // Many of something: spaces, keys, finds, references. Each was slow when one loop was in another.
  const time = (name: string, now: Partial<HelperConfig>, earlier: unknown[] = [asked]) => {
    const at = performance.now()
    shownOf({ ...base, ...now }, earlier)
    const ms = performance.now() - at
    if (ms > 3_000) slow.push(`${name}: ${Math.round(ms)} ms`)
  }
  const asked = { ...base, ...header('X-Api-Key', KEY) }
  time('spaces', header('X-Trace', `${' '.repeat(100_000)}9${KEY}`))
  time('keys', { body: JSON.stringify(Array.from({ length: 5_000 }, (_, i) => ({ password: `k${i}Zq9` }))) }, [])
  const alike = Array.from({ length: 5_000 }, (_, i) => ({ key: `item_${10_000 + i}` }))
  time('keys alike', { body: JSON.stringify(alike) }, [])
  time('short keys', { body: JSON.stringify(Array.from({ length: 8_000 }, (_, i) =>
    ({ password: (i + 50_000).toString(36).padStart(4, 'z') }))) }, [])
  time('glued', { body: KEY.repeat(10_000) })
  time('references', { body: `${KEY}{{a}}`.repeat(10_000) })
  time('apart', { body: `{"q": "${`${KEY} `.repeat(10_000)}"}` })
  assert.deepEqual(slow, [])
  console.log(`     ${Math.round(performance.now() - start)} ms`)
})
if (failures > 0) { console.error(`${failures} ai-fix-moved-keys check(s) failed`); process.exit(1) }
