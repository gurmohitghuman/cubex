// The headers an HTTP API request carries when its template sets none (lib/http-default-headers.ts): Accept and
// User-Agent, never over the template's own in any letter case. The e2e spec http-redirects checks that a real
// request carries them, on a redirect to another host too.
import assert from 'node:assert/strict'
import mod from '../../server/src/lib/http-default-headers'
import constants from '../../server/src/lib/constants'
const { withDefaultHeaders } = mod as typeof import('../../server/src/lib/http-default-headers')
const { HTTP_DEFAULT_USER_AGENT } = constants as typeof import('../../server/src/lib/constants')

// It names Cubex and carries no version: the request can go to any address.
assert.match(HTTP_DEFAULT_USER_AGENT, /^Cubex \(\+https:\/\/github\.com\/gurmohitghuman\/cubex\)$/)

// No headers: both defaults.
assert.deepEqual(withDefaultHeaders({}), { Accept: 'application/json', 'User-Agent': HTTP_DEFAULT_USER_AGENT })
console.log('ok   a template with no headers gets Accept and User-Agent')

// The template's own headers stay as they are, and other headers are untouched.
const own = { 'X-Api-Key': 'k', Authorization: 'Bearer t' }
assert.deepEqual(withDefaultHeaders(own), { ...own, Accept: 'application/json', 'User-Agent': HTTP_DEFAULT_USER_AGENT })
assert.deepEqual(own, { 'X-Api-Key': 'k', Authorization: 'Bearer t' }, 'the input is not changed')
console.log('ok   other headers untouched, the input not changed')

// A template's User-Agent or Accept wins in any letter case, and isn't sent twice under another case.
for (const name of ['User-Agent', 'user-agent', 'USER-AGENT', 'uSeR-aGeNt']) {
  const out = withDefaultHeaders({ [name]: 'MyApp/2.0 (ops@example.com)' })
  assert.equal(out[name], 'MyApp/2.0 (ops@example.com)', name)
  assert.equal(Object.keys(out).filter(k => k.toLowerCase() === 'user-agent').length, 1, name)
  assert.equal(out.Accept, 'application/json', name)
}
for (const name of ['Accept', 'accept', 'ACCEPT']) {
  const out = withDefaultHeaders({ [name]: 'application/vnd.github+json' })
  assert.equal(out[name], 'application/vnd.github+json', name)
  assert.equal(Object.keys(out).filter(k => k.toLowerCase() === 'accept').length, 1, name)
  assert.equal(out['User-Agent'], HTTP_DEFAULT_USER_AGENT, name)
}
// Set but empty is still the template's choice.
assert.equal(withDefaultHeaders({ 'user-agent': '' })['user-agent'], '')
assert.equal(withDefaultHeaders({ 'user-agent': '' })['User-Agent'], undefined)
console.log('ok   a template\'s own User-Agent or Accept wins in any letter case, empty included')
