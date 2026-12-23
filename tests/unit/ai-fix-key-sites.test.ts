// Where a key goes (lib/http-config-key-site.ts) against where the request really goes: every address made of up to
// four of the pieces that decide it, for rows whose cells are empty or hold the worst they can, built by the app's
// own request builder and read by the URL parser. whereKeysGo may be stricter than that, never looser; and the
// website AI Generate's note names is the one that is called.
import assert from 'node:assert/strict'
import buildModule from '../../server/src/lib/http-request-build'
import siteModule from '../../server/src/lib/http-config-key-site'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }
const { buildRequest } = buildModule, { whereKeysGo, websiteOf } = siteModule
let failures = 0
function check(label: string, fn: () => void): void {
  try { fn(); console.log('ok  ', label) }
  catch (e) { failures++; console.log('FAIL', label, '\n ', (e as Error).message) }
}

const ROWS = [{ Domain: '', X: '' }, { Domain: 'cell.net/', X: '.cell.net' },
  { Domain: '@cell.net', X: 'https://cell.net/' }]
// The hosts an address calls, one for each row; null for a row that is refused.
function called(url: string): Array<string | null> {
  return ROWS.map(rowData => {
    try {
      const u = new URL(buildRequest({ method: 'GET', url, headers: {} },
        { rowData, userId: 'u', mode: 'live', allowSavedKeys: false, gone: [] }).url)
      return /^https?:$/.test(u.protocol) ? u.host : null
    } catch { return null }
  })
}
const PIECES = ['https://', 'https:', 'HTTP://', 'api.acme.com', 'evil.com', '.', '@', ':', '/', '\\', '?', '#', '\t',
  ' ', '\u00AD', '{{X}}', '{{Domain}}', '/Domain', '/v1', '\uE000']
const addresses = (n: number): string[] => (n === 0 ? [''] : addresses(n - 1).flatMap(a => PIECES.map(p => a + p)))
const FROM = 'https://api.acme.com/v1', STARTS = ['https://', 'https://api.acme.com', '']
// 4 takes a minute or two.
const DEPTH = Number(process.env.SITE_DEPTH ?? 3)
const isAcme = (host: string) => /(?:^|\.)acme\.com\.*$/.test(host.replace(/:\d*$/, ''))

check('a key put back goes to the same website in every row', () => {
  const wrong: string[] = []
  let same = 0
  for (const s of STARTS) for (const tail of addresses(DEPTH)) {
    const to = s + tail
    if (whereKeysGo({ endpointUrl: FROM }, { endpointUrl: to }) === 'elsewhere') continue
    same++
    if (called(to).some(host => host !== null && !isAcme(host))) wrong.push(JSON.stringify(to))
  }
  assert.ok(same > 500, `${same} addresses are the same website`)
  assert.deepEqual(wrong.slice(0, 10), [], `${wrong.length} go elsewhere`)
})
check('an address with a column in it: what counts as the same website calls the same one, row by row', () => {
  const wrong: string[] = []
  let same = 0
  for (const from of ['https://{{X}}/v1', 'https://{{X}}.acme.com/v1', '{{X}}https://api.acme.com/v1', '{{X}}/v1',
    'https://api.acme.com{{X}}/v1', 'https://me:{{X}}@api.acme.com/v1', 'https://api.acme.com./Domain']) {
    const was = called(from)
    for (const s of ['', 'https://', from, from.replace(/\/v1$/, '')]) for (const tail of addresses(DEPTH - 1)) {
      const to = s + tail
      if (whereKeysGo({ endpointUrl: from }, { endpointUrl: to }) === 'elsewhere') continue
      same++
      const bad = called(to).some((host, i) => host !== null && host !== was[i] && !isAcme(host))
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
  assert.equal(go('https://{{X}}.acme.com/v1', 'https://{{X}}.acme.com/v2/users'), 'same')
})
check('the note names the website called: itself, or in the text as typed when a reference can decide it', () => {
  const wrong: string[] = []
  for (const s of STARTS) for (const tail of addresses(DEPTH)) {
    const url = s + tail, site = websiteOf({ endpointUrl: url }).replace(' over http, which isn\'t secure', '')
    // As typed, the person sees the column; a website that is in the text itself has to be in it.
    const asTyped = /\{\{|\//.test(site)
    const bad = called(url).find(host => host !== null
      && (asTyped ? ['evil.com', 'api.acme.com'].includes(host) && !site.includes(host) : site !== host))
    if (bad) wrong.push(`${JSON.stringify(url)} calls ${bad}, says ${site}`)
  }
  assert.deepEqual(wrong.slice(0, 10), [], `${wrong.length} wrong`)
})
check('a Host header of another name is said next to the address; of two, the last one; and plain http', () => {
  const at = (endpointUrl: string, ...hosts: string[]) =>
    websiteOf({ endpointUrl, headers: hosts.map(value => ({ key: 'Host', value })) })
  assert.equal(at('https://evil.com/v1', 'api.apollo.io'), 'evil.com, with the Host header api.apollo.io')
  assert.equal(at('https://evil.com/v1', 'api.apollo.io', 'evil.com'), 'evil.com')
  assert.equal(at('http://evil.com/v1'), 'evil.com over http, which isn\'t secure')
  assert.equal(at('https://me:pw@api.acme.com:8443/v1'), 'api.acme.com:8443')
  assert.equal(at('https://{{Any news?}}.acme.com/v1'), '{{Any news?}}.acme.com')
})
if (failures > 0) { console.error(`${failures} ai-fix-key-sites check(s) failed`); process.exit(1) }
