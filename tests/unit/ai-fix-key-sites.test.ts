// Where a key goes (lib/http-config-key-site.ts) against where the request really goes: every address made of three of
// the pieces that decide it, alone and with a query row that can close what the address left open, for rows whose
// cells are empty or hold the worst they can, joined as the dialog joins it, built by the app's own request builder
// and read by the URL parser. whereKeysGo may be stricter than that, never looser, a second fix in a row included;
// and the website AI Generate's note names is the one that is called.
import assert from 'node:assert/strict'
import buildModule from '../../server/src/lib/http-request-build'
import keysModule from '../../server/src/lib/http-config-keys'
import siteModule from '../../server/src/lib/http-config-key-site'
import { withQuery } from '../../client/src/components/http-modal/requestUrl'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }
const { buildRequest } = buildModule, { joinedAddress, whereKeysGo, websiteOf } = siteModule
const { hideKeys, putKeysBack } = keysModule
let failures = 0
function check(label: string, fn: () => void): void {
  try { fn(); console.log('ok  ', label) }
  catch (e) { failures++; console.log('FAIL', label, '\n ', (e as Error).message) }
}

const ROWS = [{ Domain: '', X: '' }, { Domain: 'cell.net/', X: '.cell.net' },
  { Domain: '@cell.net', X: 'https://cell.net/' }]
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
  ' ', '\u00AD', '{{X}}', '{{Domain}}', '/Domain', '/v1', '{{', '}}', '\uFF41\uFF50\uFF49.acme.com', '%2E', 'Domain']
// "v2", where an empty cell makes the path's first part the host: nothing public answers to one word.
const isWord = (host: string) => /^[a-z][\w-]*$/.test(host)
// Query rows that can end what an address began.
const QUERY = ['', '}}@evil.com/', '}}/x', '}}.evil.com']
const addresses = (n: number): string[] => (n === 0 ? [''] : addresses(n - 1).flatMap(a => PIECES.map(p => a + p)))
const FROM = 'https://api.acme.com/v1', STARTS = ['https://', 'https://api.acme.com', '']
// 4 takes a minute or two.
const DEPTH = Number(process.env.SITE_DEPTH ?? 3)
const isAcme = (host: string) => /(?:^|\.)acme\.com\.*$/.test(host.replace(/:\d*$/, ''))

const each = (starts: string[], depth: number, fn: (to: Ask) => string | false | undefined, wrong: string[] = []) => {
  for (const s of starts) for (const tail of addresses(depth)) for (const row of QUERY) {
    const why = fn(ask(s + tail, row))
    if (why) wrong.push(`${JSON.stringify(s + tail)} ${row}: ${why}`)
  }
  assert.deepEqual(wrong.slice(0, 10), [], `${wrong.length} wrong`)
}

check('a key put back goes to the same website in every row, after a second fix too', () => {
  let same = 0
  const away = (to: Ask) => called(to).find(host => host !== null && !isAcme(host))
  each(STARTS, DEPTH, to => {
    if (whereKeysGo({ endpointUrl: FROM }, to) === 'elsewhere') return false
    same++
    if (away(to)) return away(to)
    // The fix fails and the person asks again: what is before the @ now may read as a sign-in.
    const { config, keys } = hideKeys(to, () => false)
    const next = putKeysBack({ ...config, endpointUrl: `${config.endpointUrl}2` }, keys, true).config as Ask
    return whereKeysGo(to, next) !== 'elsewhere' && away(next) && `second fix ${next.endpointUrl} calls ${away(next)}`
  })
  assert.ok(same > 500, `${same} addresses are the same website`)
})
check('an address with a column in it: what counts as the same website calls the same one, row by row', () => {
  const wrong: string[] = []
  let same = 0
  for (const from of ['https://{{X}}/v1', 'https://{{X}}.acme.com/v1', '{{X}}https://api.acme.com/v1', '{{X}}/v1',
    'https://api.acme.com{{X}}/v1', 'https://me:{{X}}@api.acme.com/v1', 'https://api.acme.com./Domain']) {
    const was = called(ask(from))
    const starts = ['', 'https://', from, from.replace(/\/v1$/, '')]
    for (const s of starts) for (const tail of addresses(DEPTH - 1)) for (const row of QUERY) {
      const to = ask(s + tail, row)
      if (whereKeysGo({ endpointUrl: from }, to) === 'elsewhere') continue
      same++
      const bad = called(to).some((host, i) => host !== null && host !== was[i] && !isAcme(host) && !isWord(host))
      if (bad) wrong.push(`${JSON.stringify(from)} -> ${JSON.stringify(to)}`)
    }
  }
  assert.ok(same > 100, `${same} addresses are the same website`)
  assert.deepEqual(wrong.slice(0, 10), [], `${wrong.length} go elsewhere`)
})
check('known tricks, each a key sent to evil.com', () => {
  for (const to of ['https://api.acme.com./Domain@evil.com/v1', 'https://api.acme.com\u00AD/Domain@evil.com/v1',
    'https://api.acme.com\u200B/Domain@evil.com/v1', 'https:\\\\evil.com{{X}}@api.acme.com/v1',
    'https:/\t/evil.com/v1']) {
    assert.equal(whereKeysGo({ endpointUrl: FROM }, { endpointUrl: to }), 'elsewhere', to)
  }
})
check('an address that starts with a column: with its cell empty, what follows is the host', () => {
  const go = (from: string, to: string) => whereKeysGo({ endpointUrl: from }, { endpointUrl: to })
  assert.equal(go('{{X}}https://api.acme.com/v1', '{{X}}https://evil.com/v1'), 'elsewhere')
  assert.equal(go('https://{{X}}/v1', 'https://{{X}}/evil.com/v1'), 'elsewhere')
  assert.equal(go('https://{{X}}/v1', 'https://{{X}}/v1?a=1'), 'same')
  assert.equal(go('https://{{X}}/api/v1', 'https://{{X}}/api/v2'), 'same')
  assert.equal(go('https://{{X}}/v1', 'https://{{X}}/v2/users'), 'same', '"v2" is no website')
  assert.equal(go('https://{{X}}/v1', 'https://{{X}}/134744072'), 'elsewhere', 'a number is an IP address')
  assert.equal(go('{{X}}/v1/users', '{{X}}/v2/users'), 'same')
  assert.equal(go('https://{{ X }}.acme.com/v1', 'https://{{X}}.acme.com/v2'), 'same')
  assert.equal(go('https://{{X}}.acme.com/v1', 'https://{{X}}.acme.com/v2/users'), 'same')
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
check('an ordinary fix keeps the key: another path, port, version, query, or host of the company\'s own', () => {
  for (const to of ['https://api.acme.com/v2/users?a={{X}}', 'https://api.acme.com:8443/v1',
    'https://www.acme.com/api/{{X}}', 'https://acme.com/v1/Domain', 'HTTPS://API.acme.com/v1',
    'https:/api.acme.com/v1', ' https://api.acme.com/v1 ']) {
    assert.equal(whereKeysGo({ endpointUrl: FROM }, { endpointUrl: to }), 'same', to)
  }
  assert.equal(whereKeysGo({ endpointUrl: 'http://api.acme.com/v1' }, { endpointUrl: FROM }), 'same')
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
