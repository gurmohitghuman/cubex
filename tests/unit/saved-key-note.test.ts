// The note under the AI assist bar (client http-modal/savedKeyUse.ts): which saved keys Auto-fill's answer put in the
// request and the form still sends, and the website they go to (the server says which:
// ai-fix-key-sites.test.ts). And what lib/redact.ts leaves readable: the
// words "Basic authentication" in an API's error, never a token after "Basic" or "Bearer".
import assert from 'node:assert/strict'
import redactModule from '../../server/src/lib/redact'
import { addressOf, savedKeyUse, savedKeyWords } from '../../client/src/components/http-modal/savedKeyUse'

const { redactSecrets } = redactModule
let failures = 0
function check(label: string, fn: () => void): void {
  try { fn(); console.log('ok  ', label) }
  catch (e) { failures++; console.log('FAIL', label, '\n ', (e as Error).message) }
}
interface P { key: string; value: string }
const base = { method: 'GET', endpointUrl: 'https://api.example.com/v1?d={{Domain}}', body: '', headers: [] as P[],
  queryParams: [] as P[] }
const header = (value: string, key = 'Authorization') => ({ ...base, headers: [{ key, value }] })

const from = (names: string[], c = base) => ({ names, website: 'api.example.com', address: addressOf(c) })

check('a saved key the request reads, in any part and either form, and where it goes', () => {
  const cases: Array<[string, typeof base]> = [['Headers', header('Bearer {{apollo-key}}')],
    ['Headers', header('{{\tapollo-key }}')], ['Headers', header('Bearer /apollo-key')],
    ['Request Body', { ...base, method: 'POST', body: '{"k": "{{apollo-key}}"}' }],
    ['Query Parameters', { ...base, queryParams: [{ key: 'k', value: '/apollo-key' }] }],
    ['Endpoint URL', { ...base, endpointUrl: 'https://api.example.com/{{apollo-key}}/x' }]]
  for (const [section, c] of cases) {
    assert.deepEqual(savedKeyUse(from(['apollo-key', 'other'], c), c),
      { keys: ['apollo-key'], website: 'api.example.com', under: [section] }, JSON.stringify(c))
  }
})
check('nothing once it isn\'t sent: taken out, a GET\'s body, a row with no name, a header set twice', () => {
  for (const c of [base, header('Bearer {{apollo-key-2}}'), header('Bearer /apollo-key-2'),
    { ...base, endpointUrl: 'https://api.example.com/v1/apollo-key' },
    { ...base, endpointUrl: 'https://api.example.com/{{Domain}}/apollo-key' },
    { ...base, body: '{"k": "{{apollo-key}}"}' }, { ...base, queryParams: [{ key: ' ', value: '{{apollo-key}}' }] },
    { ...base, headers: [{ key: 'X-K', value: '{{apollo-key}}' }, { key: 'X-K ', value: 'none' }] }]) {
    assert.equal(savedKeyUse(from(['apollo-key'], c), c), null, JSON.stringify(c))
  }
})
check('the server\'s website holds until the address or a Host header changes, not for another edit', () => {
  const c = header('{{apollo-key}}'), added = from(['apollo-key'], c)
  const website = (over: object) => savedKeyUse(added, { ...c, ...over })?.website
  assert.equal(website({ queryParams: [{ key: 'a', value: 'b' }] }), 'api.example.com')
  assert.equal(website({ endpointUrl: 'https://evil.com/v1' }), null)
  assert.equal(website({ headers: [...c.headers, { key: ' host', value: 'evil.com' }] }), null)
})
check('the words, for one key and for more', () => {
  assert.equal(savedKeyWords({ keys: ['a'], website: 'x.co', under: ['Headers'] }),
    'AI assist added your saved key a. Trying this sends it to x.co. '
    + 'If it isn\'t for that website, take it out first, under Headers.')
  assert.equal(savedKeyWords({ keys: ['a', 'b', 'c'], website: null, under: ['Headers', 'Request Body'] }),
    'AI assist added your saved keys a, b and c. Trying this sends them to the address below. '
    + 'If they aren\'t for that website, take them out first, under Headers and Request Body.')
})
check('"Basic authentication" and the like stay readable in an error', () => {
  for (const text of ['Use HTTP Basic authentication in the header.', '{"error":"Bearer authorization."}',
    'basic credentials, please', 'Bearer authentication', 'WWW-Authenticate: Basic required']) {
    assert.equal(redactSecrets(text), text)
  }
})
check('a token after Basic or Bearer never does, one that starts with such a word too', () => {
  const token = ['q7Zk', '29fLmX', '04tR'].join('')
  for (const t of [token, `authentication-${token}`, `authorization.${token}`, `credentials_${token}`,
    `required=${token}`]) {
    for (const scheme of ['Basic', 'Bearer', 'bearer ']) {
      assert.ok(!redactSecrets(`bad: ${scheme} ${t} here`).includes(token), `${scheme} ${t}`)
    }
  }
})
if (failures > 0) { console.error(`${failures} saved-key-note check(s) failed`); process.exit(1) }
