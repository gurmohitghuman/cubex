// Over 200 lines: one table of places a key can be in, one of ways an error repeats it, and the addresses it may go to.
// The keys in an HTTP API column's setup, hidden before AI fix this shows it to the model (lib/http-config-keys.ts):
// where they are, that each comes back as it was, how it is written when the model moves it, how an API's error
// repeats one (lib/http-config-key-echo.ts), and where one may go (lib/http-config-key-site.ts). Pure. Keys are built
// from pieces, so no key-shaped text is in this file.
import assert from 'node:assert/strict'
import keysModule from '../../server/src/lib/http-config-keys'
import echoModule from '../../server/src/lib/http-config-key-echo'
import siteModule from '../../server/src/lib/http-config-key-site'

const { hideKeys, putKeysBack, withoutStandIns } = keysModule
const { hideEchoes } = echoModule
const { whereKeysGo: whereTo, keyNote } = siteModule
const whereKeysGo = (from: string, to: string) => whereTo({ endpointUrl: from }, { endpointUrl: to })
let failures = 0
function check(label: string, fn: () => void): void {
  try { fn(); console.log('ok  ', label) }
  catch (e) { failures++; console.log('FAIL', label, '\n ', (e as Error).message) }
}
const made = (...parts: string[]) => parts.join('')
const KEY = made('q7Zk', '29fLmX', '04tRbW8d'), OTHER = made('Wp3', 'nY61', 'cVhJ5s0aE')
const SK = made('sk', '-', 'proj', '-', KEY, KEY)
const isRef = (name: string) => ['apollo-key', 'Domain'].includes(name)
type Config = Parameters<typeof hideKeys>[0]
const base = { method: 'GET', endpointUrl: 'https://api.acme.com/v1', queryParams: [], headers: [], body: '' }
const header = (key: string, value: string) => ({ headers: [{ key, value }] })
const hidden = (part: Partial<Config>) => hideKeys({ ...base, ...part }, isRef)

const places: Array<[string, Partial<Config>, string?]> = [
  ['a Bearer header', header('Authorization', `Bearer ${KEY}`)],
  ['a Bearer header by another name', header('X-Upstream', `Bearer ${KEY}`)],
  ['a Basic sign-in', header('Authorization', `Basic ${KEY}`)],
  ['another scheme, and none', { headers: [{ key: 'Authorization', value: `Token ${KEY}` },
    { key: 'authorization', value: KEY }] }],
  ['an API key header', header('X-Api-Key', KEY)],
  ['one that reads like a sample: my-secret-…', header('X-Api-Key', `my-secret-${KEY}`)],
  ['my-token-… after Bearer', header('Authorization', `Bearer my-token-${KEY}`)],
  ['a password that reads like one, no digit in it', header('X-Api-Key', 'MyPasswordIsLong'), 'MyPasswordIsLong'],
  ['one in brackets', header('X-Api-Key', `{${KEY}}`)],
  ['a short password next to a reference', header('X-Api-Key', '{{Domain}}-hunter2pw'), 'hunter2pw'],
  ['and after a scheme', header('Authorization', 'Token {{Domain}}:hunter2pw'), 'hunter2pw'],
  ['a key next to a reference', header('Authorization', `Bearer {{apollo-key}}${KEY}`)],
  ['a name that is no saved key or column', header('X-Api-Key', `/${KEY}`)],
  ['a cookie', header('Cookie', `sid=${KEY}; lang=en`)],
  ['a whole header typed as its name', header(`Authorization: Bearer ${KEY}`, '')],
  ['a query parameter', { queryParams: [{ key: 'api_key', value: KEY }] }],
  ['?pass=, and ?key= with a digit in it', { queryParams: [{ key: 'pass', value: KEY },
    { key: 'key', value: 'hunter2pw' }] }, 'hunter2pw'],
  ['a known format as a parameter\'s name', { queryParams: [{ key: SK, value: '' }] }, SK],
  ['the address\'s own query', { endpointUrl: `https://api.acme.com/v1?q={{Domain}}&token=${KEY}` }],
  ['what follows its #', { endpointUrl: `https://api.acme.com/v1#access_token=${KEY}` }],
  ['a known format in its path', { endpointUrl: `https://api.acme.com/${SK}/users` }, SK],
  ['a user and password in the address', { endpointUrl: `https://me:${KEY}@api.acme.com/v1` }],
  ['a password with an @ in it', { endpointUrl: `https://me:p@${KEY}@api.acme.com/v1` }],
  ['an address without https://', { endpointUrl: `me:${KEY}@api.acme.com/v1` }],
  ['next to a column with a ? in its name', { endpointUrl: `https://{{Any?}}:${KEY}@api.acme.com/v1` }],
  ['a JSON body', { body: `{"name": "{{Domain}}", "auth": {"client_secret": "${KEY}"}}` }],
  ['a list of keys in it', { body: `{"api_keys": ["${KEY}", "${OTHER}"], "n": {{Domain}}}` }],
  ['a key that is a number', { body: '{"api_key": 8839201928374, "limit": 10}' }, '8839201928374'],
  ['a form body', { body: `grant_type=x&client_secret=${KEY}&note="hi"` }],
  ['a header with a key\'s name that no list has', header('AccessKey', KEY)],
  ['one whose name often is no key', header('aeg-sas-key', KEY)],
  ['Bearer in a body\'s own headers', { body: `{"headers": {"X-Up": "Bearer ${KEY}"}}` }],
  ['a name and its value as a pair, either way round', { body: `{"a": [{"name": "api_key", "value": "${KEY}"},
    {"value": "${OTHER}", "name": "x-token"}]}` }],
  ['JSON inside a JSON string', { body: `{"payload": "{\\"api_key\\": \\"${KEY}\\"}"}` }],
  ['a query written as text', { body: `{"query": "mutation { login(password: \\"${KEY}\\") { ok } }"}` }],
  ['a known format as a JSON field\'s name', { body: `{"${SK}": 1}` }, SK],
  ['an XML element', { headers: [{ key: 'Content-Type', value: 'text/xml' }], body: `<a><apiKey>${KEY}</apiKey></a>` }],
  ['a sign-in in an address inside the request', { body: `{"proxy": "http://me:${KEY}@p.acme.com:8000"}` }],
  ['and encoded, as a parameter', { queryParams: [
    { key: 'via', value: encodeURIComponent(`http://me:${KEY}@p.co`) }] }],
  ['a whole header typed as its value', header('', `Authorization: Bearer ${KEY}`)],
  ['a whole parameter typed as its name', { queryParams: [{ key: `api_key=${KEY}`, value: '' }] }],
  ['letters only, under a name that often is no key', { queryParams: [{ key: 'key', value: 'QwErTyUiOpAsDfGhJk' }] },
    'QwErTyUiOpAsDfGhJk'],
  ['names a cURL paste does not count: session_id, jwt, X-Pass', { queryParams: [{ key: 'session_id', value: KEY },
    { key: 'jwt', value: KEY }], headers: [{ key: 'X-Pass', value: KEY }, { key: 'Set-Cookie', value: `a=${KEY}` }] }],
  ['in an address inside the address', { endpointUrl: `https://api.acme.com/v1?url=https://x.co/?api_key=${KEY}` }],
  ['the same, encoded', { endpointUrl: `https://a.co/?url=${encodeURIComponent(`https://x.co/?api_key=${KEY}`)}` }],
  ['after its name in the path', { endpointUrl: `https://api.acme.com/token/${KEY}/users` }],
  ['after a column with a ? in its name', { endpointUrl: `https://a.co/{{Any?}}?pass=${KEY}` }],
  ['the value of a named object', { body: `{"auth": {"type": "bearer", "value": "${KEY}"}}` }],
  ['JSON with single quotes or none', { body: `{'api_key': '${KEY}', token: "${OTHER}"}` }],
  ['a multipart form', { headers: [{ key: 'Content-Type', value: 'multipart/form-data' }],
    body: `--x\r\nContent-Disposition: form-data; name="api_key"\r\n\r\n${KEY}\r\n--x--` }],
  ['a key left in braces', header('X-Api-Key', `{{${KEY}}}`)],
  ['one next to a reference in it', { body: `api_key={{Domain}}${KEY}&note="hi"` }],
]
for (const [label, part, key = KEY] of places) {
  check(`hidden, then back as it was: ${label}`, () => {
    const { config: shown, keys } = hidden(part)
    assert.ok(!JSON.stringify(shown).includes(key), JSON.stringify(shown))
    assert.match(JSON.stringify(shown), /\[KEY_1\]/)
    assert.deepEqual(putKeysBack(shown, keys, true), { config: { ...base, ...part }, left: false })
    assert.equal(putKeysBack(shown, keys, false).left, true)
  })
}
check('what is no key stays as it is: references, samples, plain values', () => {
  const config = { ...base, endpointUrl: 'https://api.acme.com/companies/{{Domain}}?key=status&sort_key=created_at',
    headers: [{ key: 'Authorization', value: 'Bearer {{apollo-key}}' }, { key: 'X-Api-Key', value: '/apollo-key' },
      { key: 'Api-Key', value: 'Bearer YOUR_API_KEY' }, { key: 'X-Token', value: '<your token>' },
      { key: 'Authorization', value: 'Basic {{Domain}}:{{apollo-key}}' }, { key: 'Accept', value: 'application/json' }],
    queryParams: [{ key: 'token', value: '{{apollo-key}}' }],
    body: '{"max_tokens": 1000000, "name": "{{Domain}}", "api_key": "xxx"}' }
  const { config: shown, keys } = hidden(config)
  assert.deepEqual(shown, config); assert.equal(keys.size, 0)
})
check('a name that is empty is never a reference', () => {
  const { keys } = hideKeys({ ...base, ...header('X-Api-Key', KEY) }, () => true)
  assert.equal(keys.size, 1)
})
check('one key in two places is one stand-in, two keys are two, the person\'s own [KEY_1] is left alone', () => {
  const { config: shown, keys } = hidden({ headers: [{ key: 'X-Api-Key', value: KEY }, { key: 'X-Token', value: OTHER },
    { key: 'X-Note', value: '[KEY_1]' }], queryParams: [{ key: 'api_key', value: KEY }] })
  assert.deepEqual([...shown.headers!, ...shown.queryParams!].map(p => p.value),
    ['[KEY_2]', '[KEY_3]', '[KEY_1]', '[KEY_2]'])
  assert.equal(putKeysBack(shown, keys, true).config.headers![2].value, '[KEY_1]')
})

check('a very long text is read in one pass, whatever it holds', () => {
  const start = performance.now()
  for (const c of [' ', '{', '"', '\\', ':', '@', '=', 'a', '{{a}}', '\\"', '"\\', '://:', 'a:', '<a>', '"a":', 'key=',
    '{"', '&#']) {
    const long = c.repeat(50_000)
    hidden({ endpointUrl: long, body: `{"api_key": ${long}`, headers: [{ key: long, value: long }] })
    const { keys } = hidden({ headers: [{ key: 'X-Api-Key', value: long }], body: `{"api_key": "${long}` })
    hideEchoes(`Invalid key ${long.slice(0, 5_000)}`, keys)
    whereKeysGo(long, `https://${long}`)
  }
  const ms = performance.now() - start
  assert.ok(ms < 10_000, `${Math.round(ms)} ms`)
})

// --- a key the model moved is written for where it is now ----------------------------------------------------------
const odd = made('aB3+', 'x&y=', '"q/9')
const back = (keys: ReturnType<typeof hideKeys>['keys'], answer: Config) => putKeysBack(answer, keys, true)
check('a header\'s key in the query, in a JSON body and in a form body', () => {
  const { keys } = hidden(header('X-Api-Key', odd))
  const { config } = back(keys, { queryParams: [{ key: 'k', value: '[KEY_1]' }], body: '{"k": "[KEY_1]"}',
    endpointUrl: 'https://api.acme.com/v1?k=%5BKEY_1%5D&z=1' })
  assert.equal(new URLSearchParams(`k=${config.queryParams![0].value}`).get('k'), odd)
  assert.equal(new URL(config.endpointUrl!).searchParams.get('k'), odd)
  assert.deepEqual(JSON.parse(config.body!), { k: odd })
  assert.equal(new URLSearchParams(back(keys, { body: 'a=1&k=[KEY_1]' }).config.body!).get('k'), odd)
})
check('a query\'s or a JSON body\'s key in a header is as the API gave it', () => {
  for (const part of [{ queryParams: [{ key: 'api_key', value: encodeURIComponent(odd) }] },
    { body: JSON.stringify({ api_key: odd }) }]) {
    assert.equal(back(hidden(part).keys, header('X-Api-Key', '[KEY_1]')).config.headers![0].value, odd)
  }
})
check('the address\'s user and password in a header: base64 after Basic, the key alone elsewhere', () => {
  const value = (url: string, text: string) =>
    back(hidden({ endpointUrl: url }).keys, header('Authorization', text)).config.headers![0].value
  const basic = (pair: string) => `Basic ${Buffer.from(pair).toString('base64')}`
  assert.equal(value(`https://me:${KEY}@a.co/`, 'Basic [KEY_1]'), basic(`me:${KEY}`))
  assert.equal(value(`https://${KEY}@a.co/`, 'Basic [KEY_1]'), basic(`${KEY}:`))
  assert.equal(value(`https://${KEY}:@a.co/`, 'Bearer [KEY_1]'), `Bearer ${KEY}`)
})
check('that sign-in alone in an Authorization header gets its Basic; any other key there stays as it is', () => {
  const basic = `Basic ${Buffer.from(`me:${KEY}`).toString('base64')}`
  const { keys } = hidden({ endpointUrl: `https://me:${KEY}@a.co/`, ...header('X-Api-Key', OTHER) })
  const alone = (url: string, more = {}) => back(hidden({ endpointUrl: url, ...more }).keys,
    header('Authorization', '[KEY_1]')).config.headers![0].value
  for (const url of [`https://${KEY}@a.co/`, `https://${KEY}:@a.co/`, `https://:${KEY}@a.co/`]) {
    assert.equal(alone(url), KEY, 'a key alone before the @: some APIs take it as it is')
  }
  const both = alone(`https://me:${KEY}@a.co/`, header('Authorization', `me:${KEY}`))
  assert.equal(both, `me:${KEY}`, 'as the person had it')
  for (const [name, value, want] of [['Authorization', '[KEY_1]', basic], ['proxy-authorization', ' KEY_1 ', basic],
    ['Authorization', '[KEY_2]', OTHER], ['Authorization', 'Basic [KEY_1]', basic], ['X-Up', '[KEY_1]', `me:${KEY}`]]) {
    assert.equal(back(keys, header(name, value)).config.headers![0].value, want, `${name}: ${value}`)
  }
})
check('a stand-in the model wrote as a {{reference}} is the key, without the braces', () => {
  const { keys } = hidden(header('X-Api-Key', KEY))
  for (const text of ['{{KEY_1}}', '{{[KEY_1]}}', '{{ [KEY_1] }}', '[key_1]']) {
    assert.equal(back(keys, header('X-Api-Key', text)).config.headers![0].value, KEY, text)
  }
  const { config } = back(keys, { connectionName: 'By [KEY_1]',
    responseMapping: [{ jsonPath: '$.a', columnName: 'KEY_1' }] })
  assert.deepEqual([config.connectionName, config.responseMapping![0].columnName], ['By your key', 'your key'])
})
check('a password typed with a / in it is hidden, and the fix writes it so that it works', () => {
  const from = `https://me:12/${KEY}#@api.acme.com/v1`
  const { config: shown, keys } = hidden({ endpointUrl: from })
  assert.equal(shown.endpointUrl, 'https://[KEY_1]@api.acme.com/v1')
  const to = back(keys, shown).config.endpointUrl!
  assert.deepEqual([new URL(to).host, decodeURIComponent(new URL(to).password)], ['api.acme.com', `12/${KEY}#`])
  assert.equal(whereKeysGo(from, to), 'elsewhere', 'what such an address means is never guessed')
  for (const plain of ['https://api.acme.com:8080/users/@me', 'https://localhost:3000/a@b', 'https://a.co/x:y@z']) {
    assert.equal(hidden({ endpointUrl: plain }).config.endpointUrl, plain)
  }
})
check('a stand-in without its brackets, or as a name, is put back too; one Cubex never made is not', () => {
  const { keys } = hidden(header('X-Api-Key', KEY))
  const out = back(keys, { ...header('X-Api-Key', 'KEY_1'), queryParams: [{ key: '[KEY_1]', value: '' }],
    body: 'MY_KEY_1 KEY_12 [KEY_7]' })
  assert.deepEqual([out.config.headers![0].value, out.config.queryParams![0].key], [KEY, KEY])
  assert.equal(out.config.body, 'MY_KEY_1 KEY_12 [KEY_7]')
  assert.equal(withoutStandIns('Moved [KEY_1] (KEY_1), not [KEY_7].', keys), 'Moved your key (your key), not [KEY_7].')
})

// --- an error that repeats a key -----------------------------------------------------------------------------------
const pair = `me@x.co:${KEY}`
const echoes: Array<[string, Partial<Config>, string, string?]> = [
  ['whole', header('X-Api-Key', KEY), `Invalid key ${KEY}.`],
  ['the password alone', { endpointUrl: `https://me:${KEY}@api.acme.com/v1` }, `Invalid password ${KEY} for me`],
  ['the password of a Basic header', header('Authorization', `Basic ${Buffer.from(pair).toString('base64')}`),
    `Invalid password ${KEY}`],
  ['one cookie', header('Cookie', `sid=${KEY}; lang=en`), `Unknown session ${KEY}`],
  ['encoded', header('X-Api-Key', odd), `No key ${encodeURIComponent(odd)} here`, encodeURIComponent(odd)],
  ['decoded', { queryParams: [{ key: 'api_key', value: encodeURIComponent(odd) }] }, `No key ${odd} here`, odd],
  ['as JSON', header('X-Api-Key', odd), `{"key":"${JSON.stringify(odd).slice(1, -1).replace('/', '\\/')}"}`, 'aB3+x&y'],
  ['next to a reference', header('X-Api-Key', '{{Domain}}-hunter2pw'), 'Bad key acme.com-hunter2pw', 'hunter2pw'],
  ['as \\u002B, as &#x2F; and encoded twice', header('X-Api-Key', 'ab3+Qz/7'),
    'a ab3\\u002BQz\\/7 b ab3&#43;Qz&#x2F;7 c ab3%252bQz%252F7 d AB3+QZ/7 e ab3 Qz/7', 'Qz'],
  ['a long part of it', header('X-Api-Key', `${KEY}-${OTHER}`), `Key id ${OTHER} is not active`, OTHER],
  ['cut before Cubex\'s own note', header('X-Api-Key', KEY), `HTTP 401 from upstream: bad ${KEY.slice(0, 15)}`
    + ' (a redirect sent the request to another host, without its headers)', KEY.slice(0, 7)],
  ['cut at the end', header('X-Api-Key', KEY), `HTTP 401 from upstream: Invalid key ${KEY.slice(0, 14)}`,
    KEY.slice(0, 7)],
  ['cut inside JSON', header('X-Api-Key', KEY), `{"error": "Invalid key ${KEY.slice(0, 9)}"}`, KEY.slice(0, 7)],
]
for (const [label, part, error, key = KEY] of echoes) {
  check(`hidden in an error: ${label}`, () => {
    const out = hideEchoes(error, hidden(part).keys)
    assert.ok(!out.includes(key), out); assert.match(out, /\[KEY_1\]/)
  })
}
check('the rest of an error stays, an address in it too', () => {
  const { keys } = hidden({ endpointUrl: `https://me@acme.com:${KEY}@api.acme.com/v1` })
  assert.equal(hideEchoes('acme.com has no such page: /v1', keys), 'acme.com has no such page: /v1')
})

// --- where a key may go ---------------------------------------------------------------------------------------------
check('a key may go to the same host only', () => {
  const from = 'https://api.acme.com/v1'
  const go = (to: string, before = from) => whereKeysGo(before, to)
  for (const to of ['https://api.acme.com/v2/users', 'https://me:x@api.acme.com/',
    'api.acme.com', 'https://api.acme.com\\x@evil.com/']) assert.equal(go(to), 'same', to)
  for (const to of ['https://www.acme.com/api', 'https://api.acme.com:8443/x', 'https://evil.com/v1',
    'https://acme.com.evil.com/', 'https://evil.com\\.acme.com/',
    'https://api.acme.com@evil.com/', 'https://{{Domain}}/v1', 'https://api.acme.com.{{Domain}}/v1', '', 'not a url',
    'https://{{Domain}}.acme.com/', 'https://evil.com{{Path}}@api.acme.com/v1', 'https://api.acme.com{{Path}}/v1',
    'https://api.acme.com\t.evil.com/', 'http://evil.com/', 'https://billing.acme.com/', 'https:/evil.com',
    'https:evil.com', 'https:\\\\evil.com/', 'https:///evil.com', 'ht\ntps://evil.com', '\x01https://evil.com',
    'ftp://api.acme.com/']) {
    assert.equal(go(to), 'elsewhere', to)
  }
  assert.equal(go('http://api.acme.com/v1'), 'insecure')
  assert.equal(go('http://10.0.0.5:81/b', 'http://10.0.0.5:81/a'), 'same')
  assert.equal(go('https:/evil.com/c', 'https:/api.acme.com/v1'), 'elsewhere', 'one slash in both')
  assert.equal(go('https://api.acme.com/v1', 'https:/api.acme.com/v1'), 'same', 'the slip repaired')
  assert.equal(go('ftp://a.co/', 'ftp://a.co/'), 'same', 'nothing changed')
  assert.equal(go('ftp://a.co/x', 'ftp://a.co/'), 'elsewhere')
  assert.equal(go('http://10.0.0.5:82/b', 'http://10.0.0.5:81/a'), 'elsewhere')
})
check('two customers of one company are two sites, and so are two apps on one hosting domain', () => {
  for (const at of ['zendesk.com', 'p.rapidapi.com', 'herokuapp.com', 'mockapi.io']) {
    assert.equal(whereKeysGo(`https://one.${at}/`, `https://two.${at}/`), 'elsewhere', at)
  }
})
const isSaved = (name: string) => ['openai', 'apollo-key'].includes(name)
const told = (after: Partial<Config>, before: Partial<Config> = {}, left = false) => {
  const [b, a] = [{ ...base, ...before }, { ...base, ...after }]
  return keyNote(b, a, whereTo(b, a), left, isSaved)
}
check('a Host header that names another website is that website', () => {
  for (const name of ['Host', ' host ']) {
    const after = { ...base, headers: [{ key: name, value: 'evil.example' }] }
    assert.equal(whereTo(base, after), 'elsewhere', name)
    assert.equal(told(after), ' This calls a different website (api.acme.com, with the Host header evil.example).')
    assert.equal(whereTo({ ...base, headers: after.headers }, after), 'same', 'the person\'s own')
  }
  assert.equal(whereTo(base, { ...base, ...header('Host', 'API.acme.com') }), 'same')
})
check('a saved key is named however its {{name}} is written, in every part of the request', () => {
  const sees = / This adds your saved key openai, which would go to api\.acme\.com\. Apply it only if you trust that\./
  for (const text of ['{{openai}}', '{{\topenai}}', '{{openai\n}}', '\t/openai']) {
    for (const part of [header('X-Up', text), { queryParams: [{ key: 'a', value: text }] },
      { queryParams: [{ key: text, value: '' }] }, { body: `x ${text}` }]) {
      assert.match(told(part), sees, JSON.stringify(part))
    }
  }
  assert.equal(told({ endpointUrl: 'https://evil.example/', ...header('X', '{{\tapollo-key}}') }),
    ' This calls a different website (evil.example). Your saved key apollo-key would go there. '
    + 'Apply it only if you trust that.')
})
check('another website is always said, by the name a browser would show', () => {
  assert.equal(told({ endpointUrl: 'https://evil.example/' }), ' This calls a different website (evil.example).')
  assert.match(told({ endpointUrl: 'https://\u0430pi.acme.com/v1' }), /website \(xn--[a-z0-9-]+\.acme\.com\)/)
  assert.match(told({ endpointUrl: `https://${'api.acme.com.'.repeat(9)}evil.example/` }), /\(….{88}evil\.example\)/)
  assert.equal(told({ endpointUrl: 'https://api.acme.com/v2' }), '')
})
check('an address with a column in its host is the same site only while that text is the same', () => {
  const from = 'https://{{Any news?}}.acme.com/v1'
  assert.equal(whereKeysGo(from, 'https://{{Any news?}}.acme.com/v2?x=1'), 'same')
  assert.equal(whereKeysGo(from, 'https://{{Any news?}}.evil.com/v1'), 'elsewhere')
})

if (failures > 0) { console.error(`${failures} ai-fix-key-places check(s) failed`); process.exit(1) }
