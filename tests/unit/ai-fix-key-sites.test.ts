// Where a key goes (lib/http-config-key-site.ts) against where the request really goes: every address made of three of
// the pieces that decide it, alone and with a query row that can close what the address left open, for rows whose
// cells are empty or hold the worst they can, joined as the dialog joins it, built by the app's own request builder
// and read by the URL parser. What counts as the same website calls, in every row, what the request called before: that
// holds for one fix, so for any number of them in a row. whereKeysGo may be stricter than that, never looser. And the
// website AI Generate's note names is the one that is called.
import assert from 'node:assert/strict'
import buildModule from '../../server/src/lib/http-request-build'
import keysModule, { type HelperConfig } from '../../server/src/lib/http-config-keys'
import siteModule from '../../server/src/lib/http-config-key-site'
import { withQuery } from '../../client/src/components/http-modal/requestUrl'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }
const { buildRequest } = buildModule, { joinedAddress, keyNote, whereKeysGo, websiteOf } = siteModule
const { hideKeys, putKeysBack } = keysModule
let failures = 0
function check(label: string, fn: () => void): void {
  try { fn(); console.log('ok  ', label) }
  catch (e) { failures++; console.log('FAIL', label, '\n ', (e as Error).message) }
}

const ROWS = [{ Domain: '', X: '' }, { Domain: 'cell.net/', X: '.cell.net' },
  { Domain: '@cell.net', X: 'https://cell.net/' }, { Domain: 'joe@cell.net/', X: '' }]
type Ask = { endpointUrl: string; queryParams?: Array<{ key: string; value: string }> }
const ask = (endpointUrl: string, row?: string): Ask =>
  (row ? { endpointUrl, queryParams: [{ key: row, value: '' }] } : { endpointUrl })
// The hosts a request calls, one for each row; null for a row that is refused.
function called({ endpointUrl, queryParams = [] }: Ask): Array<string | null> {
  const query = queryParams.map(p => `${p.key}=${p.value}`).join('&')
  const url = query ? withQuery(endpointUrl, query) : endpointUrl
  return ROWS.map(rowData => {
    try {
      const u = new URL(buildRequest({ method: 'GET', url, headers: {} },
        { rowData, userId: 'u', mode: 'live', allowSavedKeys: false, gone: [] }).url)
      return /^https?:$/.test(u.protocol) ? u.host : null
    } catch { return null }
  })
}
const PIECES = ['https://', 'https:', 'HTTP://', 'api.acme.com', 'evil.com', '.', '@', ':', '/', '\\', '?', '#', '\t',
  ' ', '\u00AD', '{{X}}', '{{Domain}}', '/Domain', '/v1', '{{', '}}', '\uFF41\uFF50\uFF49.acme.com', '%2E', 'Domain',
  '-', '\u0001']
// Query rows that can end what an address began.
const QUERY = ['', '}}@evil.com/', '1@evil.com/']
const addresses = (n: number): string[] => (n === 0 ? [''] : addresses(n - 1).flatMap(a => PIECES.map(p => a + p)))
const FROM = 'https://api.acme.com/v1', STARTS = ['https://', 'https://api.acme.com', '\u0001https://api.acme.com', '']
// 4 takes a minute or two.
const DEPTH = Number(process.env.SITE_DEPTH ?? 3)

const each = (starts: string[], depth: number, fn: (to: Ask) => string | false | undefined, wrong: string[] = []) => {
  for (const s of starts) for (const tail of addresses(depth)) for (const row of QUERY) {
    const why = fn(ask(s + tail, row))
    if (why) wrong.push(`${JSON.stringify(s + tail)} ${row}: ${why}`)
  }
  assert.deepEqual(wrong.slice(0, 10), [], `${wrong.length} wrong`)
}

check('a key put back goes to the same website in every row, after a second fix too', () => {
  let same = 0
  const away = (to: Ask) => called(to).find(host => host !== null && host !== 'api.acme.com')
  each(STARTS, DEPTH, to => {
    if (whereKeysGo({ endpointUrl: FROM }, to) === 'elsewhere') return false
    same++
    if (away(to)) return away(to)
    // The fix fails and the person asks again: it is their own address now, and evil.com still isn't. Nor is what the
    // model makes of the address it is shown.
    if (whereKeysGo(to, { endpointUrl: 'https://evil.com/v1' }) !== 'elsewhere') return 'then evil.com is the same'
    const { config, keys } = hideKeys(to, () => false)
    const shown = config.endpointUrl!
    for (const endpointUrl of [`${shown}2`, `https://${shown.replace(/^https?:\/\//, '')}`]) {
      const next = putKeysBack({ ...config, endpointUrl }, keys, true).config as Ask
      if (whereKeysGo(to, next) !== 'elsewhere' && away(next)) return `second fix calls ${away(next)}`
    }
    return false
  })
  assert.ok(same > 500, `${same} addresses are the same website`)
})
check('an address with a column in it: what counts as the same website calls the very same one, row by row', () => {
  const wrong: string[] = [], reached = new Set<string>()
  const froms = ['https://{{X}}/v1', 'https://{{X}}/{{Domain}}', 'https://{{X}}/{{Domain}}/v1',
    'https://{{X}}{{Domain}}/v1', 'https://{{X}}.acme.com/v1', 'https://{{X}}:443/v1', '{{X}}https://api.acme.com/v1',
    '{{X}}/v1', '{{X}}/evil.com/v1', 'https://api.acme.com{{X}}/v1',
    'https://me:{{X}}@api.acme.com/v1', 'https://{{X}}@{{Domain}}/v1',
    'https://api.acme.com./Domain', 'http://{{X}}/evil.com']
  for (const from of froms) {
    const was = called(ask(from))
    const starts = ['', 'https://', from, `${from}-`, `https://${from}`, from.replace(/\/v1$/, ''),
      from.replace(/^http:/, 'https:')]
    for (const s of starts) for (const tail of ['', ...addresses(DEPTH - 1)]) for (const row of QUERY) {
      const to = ask(s + tail, row)
      if (whereKeysGo({ endpointUrl: from }, to) === 'elsewhere') continue
      if (to.endpointUrl !== from) reached.add(from)
      if (called(to).some((host, i) => host !== null && host !== was[i])) wrong.push(`${from} -> ${JSON.stringify(to)}`)
    }
  }
  assert.deepEqual([...reached].sort(), ['https://api.acme.com{{X}}/v1', 'https://me:{{X}}@api.acme.com/v1',
    'https://{{X}}.acme.com/v1', 'https://{{X}}:443/v1'], 'the ones a fix may change and keep the key')
  assert.deepEqual(wrong.slice(0, 10), [], `${wrong.length} go elsewhere`)
})
check('no change of the header rows that counts as the same website changes the Host that is sent', () => {
  const names = ['Host', 'host', ' HOST ', 'Host:evil.com', 'host:', 'X', '{{X}}Host', '/Domain', '{{X}}']
  const values = ['evil.com', 'evil.com:443', '443', '', 'api.acme.com', '\u00a0api.acme.com', '{{X}}']
  const one = names.flatMap(key => values.map(value => ({ key, value })))
  const some = (i: number) => one.filter((_, j) => (i * 7 + j) % 18 === 0)
  const lists = [[], ...one.map(h => [h]), ...one.flatMap((h, i) => some(i).map(g => [h, g]))]
  // The Host each row sends, the address's own when none is. Built header by header: one that is refused sends nothing,
  // and the next fix may repair it. Of two that come out as one name the last is sent.
  const sent = (headers: typeof one) => JSON.stringify(['', 'host', 'Host'].map(X => {
    const made = [...new Map(headers.map(h => [h.key.trim(), h.value]))].flatMap(([name, value]) => {
      try {
        return Object.entries(buildRequest({ method: 'GET', url: FROM, headers: { [name]: value } },
          { rowData: { X, Domain: X }, userId: 'u', mode: 'live', allowSavedKeys: false, gone: [] }).headers)
      } catch { return [] }
    }).filter(([k]) => k.toLowerCase() === 'host')
    const hosts = Object.values(Object.fromEntries(made)).map(v => String(v).replace(/^[ \t]+|[ \t]+$/g, ''))
    return hosts.length > 0 ? hosts : ['api.acme.com']
  }))
  const hosts = lists.map(sent)
  const wrong: string[] = []
  let same = 0
  lists.forEach((from, i) => lists.forEach((to, j) => {
    if (i === j) return
    if (whereKeysGo({ endpointUrl: FROM, headers: from }, { endpointUrl: FROM, headers: to }) !== 'same') return
    same++
    if (hosts[i] !== hosts[j]) wrong.push(JSON.stringify([from, to]))
  }))
  assert.ok(same > 500, `${same} changes are the same website`)
  assert.deepEqual(wrong.slice(0, 5), [], `${wrong.length} send another Host`)
})
check('after any fix that counts as the same website, evil.com is still another', () => {
  for (const from of [FROM, 'https://api.acme.com:80{{X}}/v1', 'https://api.acme.com:{{Port?}}/v1', 'http://crm/v1',
    'https://me:{{X}}@api.acme.com/v1', 'https://{{X}}/v1', '{{X}}/v1', 'https://[2606:4700::1111]/v1']) {
    for (const end of ['/x@evil.com/', ':80/x@evil.com/', ':443\u0001', '\\/@evil.com/', '?x=1@evil.com/',
      '#@evil.com/']) {
      for (const lead of ['', '\u0001', ' ', '\t']) for (const row of ['', '1@evil.com/']) {
        const to = ask(lead + from.replace(/\/v1$/, '') + end, row)
        if (whereKeysGo({ endpointUrl: from }, to) === 'elsewhere') continue
        for (const next of ['https://evil.com/v1', 'http://evil.com/v1', 'https://[KEY_1]@evil.com/']) {
          assert.equal(whereKeysGo(to, { endpointUrl: next }), 'elsewhere', JSON.stringify([from, to, next]))
        }
      }
    }
  }
})
check('known tricks, each a key sent to evil.com', () => {
  for (const to of ['https://api.acme.com./Domain@evil.com/v1', 'https://api.acme.com\u00AD/Domain@evil.com/v1',
    'https://api.acme.com\u200B/Domain@evil.com/v1', 'https:\\\\evil.com{{X}}@api.acme.com/v1',
    'https:/\t/evil.com/v1']) {
    assert.equal(whereKeysGo({ endpointUrl: FROM }, { endpointUrl: to }), 'elsewhere', to)
  }
  for (const [from, to] of [['https://{{X}}/{{Domain}}', 'https://{{X}}/{{Domain}}/evil.com/v1'],
    ['https://{{Site@evil.com/x}}/v1', 'https://evil.com/v1'], ['{{X}}/users.info', 'https://{{X}}/users.info']]) {
    assert.equal(whereKeysGo({ endpointUrl: from }, { endpointUrl: to }), 'elsewhere', to)
  }
  const rows = (key: string) => ({ endpointUrl: 'https://{{a', queryParams: [{ key, value: '' }] })
  assert.equal(whereKeysGo(rows('}}.acme.com/v1'), rows('}}.evil.com/v1')), 'elsewhere', 'a query row holds the host')
  const host = (key: string, value: string) => ({ endpointUrl: FROM, headers: [{ key, value }] })
  assert.equal(whereKeysGo(host('Host:evil.com', '443'), host('Host', 'evil.com:443')), 'elsewhere')
})
check('an address that is only a column up to its path: the key stays while the address does', () => {
  const go = (from: string, to: string) => whereKeysGo({ endpointUrl: from }, { endpointUrl: to })
  for (const from of ['https://{{X}}/v1', '{{X}}/v1', '{{X}}https://api.acme.com/v1', 'https://{{X}}']) {
    assert.equal(go(from, from), 'same', from)
    for (const to of [`${from}/users`, `${from}?a=1`, `https://${from}`]) assert.equal(go(from, to), 'elsewhere', to)
  }
  assert.equal(go('https://{{ X }}.acme.com/v1', 'https://{{X}}.acme.com/v2'), 'same')
  assert.equal(go('https://{{X}}.acme.com/v1', 'https://{{X}}.acme.com/v2/users?a={{Domain}}'), 'same')
  assert.equal(go('http://{{X}}.acme.com/v1', 'https://{{X}}.acme.com/v1'), 'same')
  assert.equal(go('https://{{X}}.acme.com/v1', 'http://{{X}}.acme.com/v1'), 'insecure')
  assert.equal(go('https://{{X}}.acme.com/v1', 'https://{{Domain}}.acme.com/v1'), 'elsewhere')
})
check('the note names the website called: itself, or the text as typed when a column can decide it, or none', () => {
  each(STARTS, DEPTH, to => {
    const site = websiteOf(to)?.replace(' over http, which isn\'t secure', '')
    // As typed, the person sees the column; a website that is in the text itself has to be in it.
    return site && called(to).find(host => host !== null
      && (/\{\{|\//.test(site) ? ['evil.com', 'api.acme.com'].includes(host) && !site.includes(host) : site !== host))
      && `says ${site}`
  })
})
check('the query rows are joined as the dialog joins them', () => {
  for (const url of ['https://a.co', 'https://a.co?x=1', 'https://a.co/{{Any?}}', 'https://a.co/{{Any']) {
    const rows = [{ key: ' a ', value: '1' }, { key: ' ', value: 'no name' }, { key: 'b', value: '{{X}}' }]
    assert.equal(joinedAddress({ endpointUrl: url, queryParams: rows }), withQuery(url, 'a=1&b={{X}}'))
    assert.equal(joinedAddress({ endpointUrl: url, queryParams: [] }), url)
  }
})
check('an ordinary fix keeps the key: another path, version, query, or a slip in the address repaired', () => {
  const go = (from: string, to: string) => whereKeysGo({ endpointUrl: from }, { endpointUrl: to })
  for (const to of ['https://api.acme.com/v2/users?a={{X}}', 'https://api.acme.com/{{X}}',
    'https://api.acme.com/v1/Domain', 'HTTPS://API.acme.com/v1', 'https:/api.acme.com/v1',
    ' https://api.acme.com/v1 ', 'https://api.acme.com:443/v1']) {
    assert.equal(go(FROM, to), 'same', to)
  }
  assert.equal(go('http://api.acme.com/v1', FROM), 'same')
  assert.equal(go('api.acme.com/v1', FROM), 'same')
  assert.equal(go('https://me:pw@api.acme.com/v1', FROM), 'same')
})
check('any other host asks for the key again, the company\'s own and another port too', () => {
  for (const [from, to] of [[FROM, 'https://www.acme.com/api'], [FROM, 'https://acme.com/v1'],
    [FROM, 'https://api.acme.com:8443/v1'], ['https://tenant.acme.com/v1', 'https://other.acme.com/v1'],
    ['http://10.0.0.5:81/a', 'http://10.0.0.5:82/a']]) {
    assert.equal(whereKeysGo({ endpointUrl: from }, { endpointUrl: to }), 'elsewhere', to)
  }
})
check('the person is told something they can read when the address doesn\'t say', () => {
  const at = (endpointUrl: string, value = ''): HelperConfig => ({ endpointUrl, headers: [{ key: 'X', value }] })
  const says = (from: string, to: HelperConfig) =>
    keyNote(at(from), to, whereKeysGo(at(from), to), false, name => name === 'openai')
  assert.equal(says('https://{{X}}/{{Domain}}', at('https://{{X}}/{{Domain}}', '{{openai}}')),
    ' This adds your saved key openai, which would go to a website Cubex can\'t tell. Apply it only if you trust that.')
  for (const [from, to] of [['https://{{X}}/v1.1/a', 'https://{{X}}/v1.2/a'],
    ['https://{{X}}.пример.рф/v1', 'https://{{X}}.пример.рф/v2'],
    ['https://[2606:4700::1111]/v1', 'https://[2606:4700::1111]/v2'], ['{{X}}/v1', 'https://{{X}}/v1']]) {
    assert.equal(says(from, at(to)), ' Cubex can\'t tell which website this calls.', 'not "a different website"')
  }
  assert.equal(says(FROM, at('https://www.acme.com/v1')), ' This calls a different website (www.acme.com).')
  const maybe = ' This calls api.acme.com. Cubex can\'t tell if that\'s the same website as before.'
  assert.equal(says('https://{{openai}}@api.acme.com/v1', at(FROM, 'Bearer {{openai}}')),
    `${maybe} Your saved key openai would go there. Apply it only if you trust that.`)
  const wrongHost = { endpointUrl: FROM, headers: [{ key: 'Host', value: FROM }] }
  assert.equal(keyNote(wrongHost, at(FROM), whereKeysGo(wrongHost, at(FROM)), false, () => false), maybe)
  for (const from of ['https://{{X}}@api.acme.com/v1', 'https://{{x@evil.com}}/v1', FROM]) {
    assert.equal(says(from, at('https://evil.com/v1')), ' This calls a different website (evil.com).')
  }
})
check('a Host header of another name is said next to the address; of two, the last one; and plain http', () => {
  const at = (endpointUrl: string, ...hosts: string[]) =>
    websiteOf({ endpointUrl, headers: hosts.map(value => ({ key: 'Host', value })) })
  assert.equal(at('https://evil.com/v1', 'api.apollo.io'), 'evil.com, with the Host header api.apollo.io')
  assert.equal(at('https://evil.com/v1', 'api.apollo.io', 'evil.com'), 'evil.com')
  assert.equal(at('http://evil.com/v1'), 'evil.com over http, which isn\'t secure')
  assert.equal(at('https://me:pw@api.acme.com:8443/v1'), 'api.acme.com:8443')
  assert.equal(at('https://{{Any news?}}.acme.com/v1'), '{{Any news?}}.acme.com')
  assert.equal(at(`https://evil.com{{X}}.${'sign-in.'.repeat(11)}@api.acme.com/v1`), null, 'too long to read')
  assert.equal(at('https://api.\u0430cme.com{{X}}/v1'), null, 'a letter that only looks like an a')
  assert.equal(at('https://<your-domain>.zendesk.com/v1'), null)
  const named = (key: string) =>
    websiteOf({ endpointUrl: 'https://api.acme.com/', headers: [{ key, value: 'evil.com' }] })
  assert.equal(named('{{X}}Host'), 'api.acme.com, with the header {{X}}Host: evil.com')
  assert.equal(named('X-Forwarded-For'), 'api.acme.com')
})
if (failures > 0) { console.error(`${failures} ai-fix-key-sites check(s) failed`); process.exit(1) }
