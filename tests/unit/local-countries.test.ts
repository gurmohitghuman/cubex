// A local business table's countries, pure: the app's dialog ships its own list (client/src/components/local/
// countries.ts) and the server checks every country against its own (server/src/lib/local/countries.ts); the two
// stay the same, codes and names. Only ISO's countries (and Kosovo) are countries: the EU, the UN, test codes and
// countries that no longer exist are refused, with a clear message; UK, which people type, is the United Kingdom.
import assert from 'node:assert/strict'
import { COUNTRY_CODES as APP_CODES, countryList } from '../../client/src/components/local/countries'
import countriesMod from '../../server/src/lib/local/countries'
import areasMod from '../../server/src/lib/local/areas'
import inputMod from '../../server/src/lib/local/input'
import { passed } from './ends-on-its-own'
const { COUNTRY_CODES, countryCodeOf } = countriesMod as typeof import('../../server/src/lib/local/countries')
const { countryName } = areasMod as typeof import('../../server/src/lib/local/areas')
const { localInputOf } = inputMod as typeof import('../../server/src/lib/local/input')

// The same list in the app and on the server.
assert.deepEqual([...APP_CODES], [...COUNTRY_CODES])
assert.equal(COUNTRY_CODES.length, 250)
assert.deepEqual([...COUNTRY_CODES], [...COUNTRY_CODES].sort(), 'sorted, each once')
assert.equal(new Set(COUNTRY_CODES).size, COUNTRY_CODES.length)
const list = countryList()
assert.equal(list.length, 250)
for (const c of list) assert.equal(c.name, countryName(c.code), `${c.code}: the server names it the same`)
assert.deepEqual(list.map(c => c.name), [...list.map(c => c.name)].sort((a, b) => a.localeCompare(b, 'en')))
assert.ok(list.some(c => c.code === 'AU' && c.name === 'Australia'))
assert.ok(!list.some(c => ['EU', 'UN', 'EZ', 'XA', 'UK'].includes(c.code)))

// Only real countries: ISO's codes (and Kosovo).
for (const code of ['EU', 'UN', 'EZ', 'XA', 'XB', 'QO', 'ZZ', 'UK', 'SU', 'YU', 'AC', 'U1', 'TA', 'IC', 'CS', 'AN']) {
  assert.equal(countryName(code), null, code)
}
assert.deepEqual(['us', 'GB', 'AU', 'XK'].map(countryName), ['United States', 'United Kingdom', 'Australia', 'Kosovo'])

// UK is the United Kingdom; any capitals and spaces.
assert.deepEqual(['UK', 'uk', ' Uk ', 'gb', 'au'].map(countryCodeOf), ['GB', 'GB', 'GB', 'GB', 'AU'])
const made = (country: unknown) => localInputOf({ business: 'plumbers', areas: ['Leeds'], country }, 'v1')
for (const typed of ['UK', 'uk', 'GB']) {
  const out = made(typed)
  assert.ok('ok' in out, JSON.stringify(out))
  assert.equal(out.ok.country, 'GB', typed)
  assert.deepEqual(out.ok.areas, ['Leeds, United Kingdom'], typed)
}
// Left out: required. Letters that name no country: said so.
for (const country of [undefined, '', '  ']) {
  const out = made(country)
  const required = 'country is required: its two letters, such as US, GB or AU.'
  assert.ok('error' in out && out.error === required, String(country))
}
for (const country of ['ZZ', 'EU', 'Australia']) {
  const out = made(country)
  assert.ok('error' in out, country)
  assert.equal(out.error, `country "${country}" isn't a country's two letters: such as US, GB or AU.`)
}

console.log('All local-countries checks passed.')
passed()
