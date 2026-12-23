// The note under the AI assist bar (client http-modal/savedKeyUse.ts): which saved keys Auto-fill's answer put in the
// request and the form still reads, and the website they would go to. And what lib/redact.ts leaves readable: the
// words "Basic authentication" in an API's error, never a token after "Basic" or "Bearer".
import assert from 'node:assert/strict'
import redactModule from '../../server/src/lib/redact'
import { websiteOf } from '../../client/src/components/http-modal/requestUrl'
import { savedKeyUse, savedKeyWords } from '../../client/src/components/http-modal/savedKeyUse'

const { redactSecrets } = redactModule
let failures = 0
function check(label: string, fn: () => void): void {
  try { fn(); console.log('ok  ', label) }
  catch (e) { failures++; console.log('FAIL', label, '\n ', (e as Error).message) }
}
const base = { endpointUrl: 'https://api.example.com/v1?d={{Domain}}', body: '', headers: [], queryParams: [] }
const header = (value: string, key = 'Authorization') => ({ ...base, headers: [{ key, value }] })

check('a saved key the request reads, in any part and either form, and where it goes', () => {
  const cases: Array<[string, Parameters<typeof savedKeyUse>[1]]> = [['Headers', header('Bearer {{apollo-key}}')],
    ['Headers', header('{{\tapollo-key }}')], ['Headers', header('Bearer /apollo-key')],
    ['Request Body', { ...base, body: '{"k": "{{apollo-key}}"}' }],
    ['Query Parameters', { ...base, queryParams: [{ key: 'k', value: '/apollo-key' }] }],
    ['Endpoint URL', { ...base, endpointUrl: 'https://api.example.com/{{apollo-key}}/x' }]]
  for (const [section, c] of cases) {
    assert.deepEqual(savedKeyUse(['apollo-key', 'other'], c),
      { keys: ['apollo-key'], website: 'api.example.com', under: [section] }, JSON.stringify(c))
  }
})
check('nothing once it is out of the request, or only text that looks like it', () => {
  for (const c of [base, header('Bearer {{apollo-key-2}}'), header('Bearer /apollo-key-2'),
    { ...base, endpointUrl: 'https://api.example.com/v1/apollo-key' },
    { ...base, endpointUrl: 'https://api.example.com/{{Domain}}/apollo-key' }]) {
    assert.equal(savedKeyUse(['apollo-key'], c), null, JSON.stringify(c))
  }
})
check('the website: without a sign-in, with a column in it, by its Host header', () => {
  const at = (url: string, headers: Array<{ key: string; value: string }> = []) => websiteOf(url, headers)
  assert.equal(at('https://me:pw@api.acme.com:8443/v1'), 'api.acme.com:8443')
  assert.equal(at('api.acme.com/v1'), 'api.acme.com')
  assert.equal(at('https:/evil.com/x'), 'evil.com')
  assert.equal(at('https://{{Any news?}}.acme.com/v1'), '{{Any news?}}.acme.com')
  assert.equal(at('https://api.acme.com/', [{ key: ' host', value: 'evil.com' }]), 'evil.com')
  assert.equal(at(''), '')
})
check('the words, for one key and for more', () => {
  assert.equal(savedKeyWords({ keys: ['a'], website: 'x.co', under: ['Headers'] }),
    'AI assist added your saved key a. Trying this sends it to x.co. '
    + 'If it isn\'t for that website, take it out first, under Headers.')
  assert.equal(savedKeyWords({ keys: ['a', 'b', 'c'], website: '', under: ['Headers', 'Request Body'] }),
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
