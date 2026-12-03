// The day copies of ready-made tables' searches and a local table's areas, pure (its countries:
// local-countries.test.ts):
// - stampDay (lib/list-day-copy.ts) finds First seen's copy among those from no column, the copies laid out as now
//   first: the marked one (`stamp`), else (a setup made before the mark) the day copy, else the one copy shaped as
//   released setups wrote it ('' or a YYYY-MM-DD day: lib/old-day-copy.ts), else the one into First seen. A renamed
//   First seen keeps its name and isn't made again, on hiring and social setups as released (3d31a549), beside an
//   asker's own fixed copy (a Source, a Platform, a Team: kept as it is); a marked copy is added only when none fits
//   (First seen deleted), or when two copies have that shape (neither is known for sure);
// - a Social research search set up before v0.8.55 (a fixed First seen: '' or a day) writes each post's day now,
//   wherever its setup is used (lib/social/search-copies.ts), a Platform the asker added kept beside it; new ones,
//   other tools and other list jobs stay as they are, and Open roles' upgrade still applies (listCopiesNow);
// - the Maps search's Search and Area columns come from its bindings, a column Searches lacks left out;
// - another country's name alone is a place in the table's country (Georgia in the US), after a comma it is that
//   country;
// - a Searches row is made ready (readySearch), but a cell holding a run's mark is never written.
import assert from 'node:assert/strict'
import dayMod from '../../server/src/lib/list-day-copy'
import socialMod from '../../server/src/lib/social/search-copies'
import areasMod from '../../server/src/lib/local/areas'
import specMod from '../../server/src/lib/local/spec'
import rolesMod from '../../server/src/lib/hiring/open-roles-input'
import { passed } from './ends-on-its-own'
const { stampDay, listCopiesNow } = dayMod as typeof import('../../server/src/lib/list-day-copy')
const { socialSearchCopies } = socialMod as typeof import('../../server/src/lib/social/search-copies')
const { areaIn, readySearch } = areasMod as typeof import('../../server/src/lib/local/areas')
const { searchColumnsOf } = specMod as typeof import('../../server/src/lib/local/spec')
const { openRolesCopies } = rolesMod as typeof import('../../server/src/lib/hiring/open-roles-input')

// stampDay: the marked copy from no column, its column kept. `maps` lays out no copy anew (listCopiesNow).
const maps = { toolId: 'crawl4ai.google.serp.maps', keep: true }
const hiring = { toolId: 'treg.companies.jobs.search', keep: true }
const words = { from: 'Search', to: 'Search' }
const berlin = { day: 'Europe/Berlin' }
const stamp = (copy: Parameters<typeof stampDay>[0], put: Parameters<typeof stampDay>[2], job = maps) =>
  stampDay(copy, 'First seen', put, job)
assert.deepEqual(stamp([words, { from: '', to: 'Found on', value: '', stamp: true }], berlin),
  [words, { from: '', to: 'Found on', ...berlin, stamp: true }], 'a renamed First seen keeps its name, once')
const role = { from: 'Role', to: 'Search' }
const seen = { from: '', to: 'Seen', value: 'Nov 30', stamp: true as const }
assert.deepEqual(stamp([role, { from: '', to: 'First seen', day: null }, seen], { value: 'Dec 2' }),
  [role, { from: '', to: 'First seen', day: null }, { ...seen, value: 'Dec 2' }], 'the mark first')
assert.deepEqual(stamp([{ from: '', to: 'First seen', day: null }, words], { value: 'Dec 2' }),
  [words, { from: '', to: 'First seen', value: 'Dec 2', stamp: true }], 'made before the mark: its day copy')
assert.deepEqual(stamp([words], { day: null }), [words, { from: '', to: 'First seen', day: null, stamp: true }])
// Another fixed copy, before First seen's: kept as it is.
const source = { from: '', to: 'Lead source', value: 'Maps' }
assert.deepEqual(stamp([words, source, { from: '', to: 'First seen', day: null }], berlin),
  [words, source, { from: '', to: 'First seen', ...berlin, stamp: true }], 'the day copy')
const team = { from: '', to: 'Team', value: 'Sales' }
assert.deepEqual(stamp([role, { from: '', to: 'First seen', value: 'Nov 30' }, team], { value: 'Dec 2' }),
  [role, team, { from: '', to: 'First seen', value: 'Dec 2', stamp: true }], 'made before the mark: into First seen')

// Released setups (3d31a549), First seen renamed: the one copy shaped as they wrote it, marked, its name kept.
const linkedIn = { from: '', to: 'Source', value: 'LinkedIn' }
const checked = { from: '', to: 'Found on', value: '2026-11-30' }
assert.deepEqual(stamp([role, checked], { value: '2026-12-03' }, hiring),
  [role, { from: '', to: 'Found on', value: '2026-12-03', stamp: true }], 'a hiring check, renamed')
assert.deepEqual(stamp([role, checked, linkedIn], { value: '2026-12-03' }, hiring),
  [role, linkedIn, { from: '', to: 'Found on', value: '2026-12-03', stamp: true }], 'beside Source = LinkedIn')
assert.deepEqual(stamp([words, team, { from: '', to: 'Found on', value: '' }], { day: null }),
  [words, team, { from: '', to: 'Found on', day: null, stamp: true }], 'never checked (create\'s empty text)')
const tiktokJob = { toolId: 'anyapi.tiktok.search.videos', keep: true }
const words2 = { from: 'Search words', to: 'Search' }
const tiktokPlatform = { from: '', to: 'Platform', value: 'TikTok' }
assert.deepEqual(stamp([words2, { from: '', to: 'Seen on', value: '2026-11-20' }, tiktokPlatform], { day: 'UTC' },
  tiktokJob), [words2, tiktokPlatform, { from: '', to: 'Seen on', day: 'UTC', stamp: true }],
'a Social research search, renamed, beside its Platform')
// None of that shape (First seen deleted), or two: the asker's copies kept, a marked First seen added.
assert.deepEqual(stamp([role, linkedIn], { value: 'Dec 2' }, hiring),
  [role, linkedIn, { from: '', to: 'First seen', value: 'Dec 2', stamp: true }], 'Source = LinkedIn stays')
const two = [words, { from: '', to: 'Found on', value: '' }, { from: '', to: 'Imported', value: '2026-01-05' }]
assert.deepEqual(stamp(two, { day: null }), [...two, { from: '', to: 'First seen', day: null, stamp: true }],
  'two copies of that shape: neither')

// A Social research search's old First seen: a fixed text becomes each post's day (UTC), its id and column kept.
const tiktok = 'anyapi.tiktok.search.videos'
const old = [{ id: 'a', from: 'Search words', to: 'Search' },
  { id: 'b', from: '', to: 'Found on', value: '2026-11-20' }]
assert.deepEqual(socialSearchCopies(tiktok, true, old),
  [old[0], { id: 'b', from: '', to: 'Found on', day: null, stamp: true }])
assert.deepEqual(socialSearchCopies(tiktok, true, [old[0], { ...old[1], value: '' }])[1],
  { id: 'b', from: '', to: 'Found on', day: null, stamp: true }, 'a table never searched (create\'s empty text)')
const now = [old[0], { id: 'b', from: '', to: 'First seen', day: 'Europe/Berlin' }]
assert.equal(socialSearchCopies(tiktok, true, now), now, 'set up now: as it is')
assert.equal(socialSearchCopies(tiktok, false, old), old, 'posts not kept: not a Social research search')
const comments = [{ id: 'c', from: 'Post', to: 'Post' }, { id: 'd', from: '', to: 'Platform', value: 'TikTok' }]
assert.equal(socialSearchCopies('treg.tiktok.video.comments', true, comments), comments, 'comments keep Platform')
const platform = [old[0], { id: 'p', from: '', to: 'Platform', value: 'TikTok' }]
assert.equal(socialSearchCopies(tiktok, true, platform), platform, 'a fixed Platform on a search is the asker\'s')
assert.deepEqual(socialSearchCopies(tiktok, true, [...old, platform[1]]),
  [old[0], { id: 'b', from: '', to: 'Found on', day: null, stamp: true }, platform[1]], 'beside a Platform')
const marked = [old[0], { ...old[1], stamp: true as const }, { id: 'q', from: '', to: 'Note', value: '' }]
assert.equal(socialSearchCopies(tiktok, true, marked), marked, 'marked already: as it is')
assert.equal(socialSearchCopies(tiktok, true, [old[0], { ...old[1], value: 'Nov 20' }])[1].value, 'Nov 20',
  'only the texts old setups wrote')
assert.deepEqual(listCopiesNow(tiktok, true, old), socialSearchCopies(tiktok, true, old))
const roles = [{ from: 'Website', to: 'Domain' }, { from: '', to: 'First seen', value: '2026-11-01' }]
assert.deepEqual(listCopiesNow('hirebase.jobs.search', true, roles),
  [{ from: 'Website', to: 'Domain', clean: 'domain' }, { from: '', to: 'First seen', day: null, stamp: true }],
  'Open roles too')
const hirebase = 'hirebase.jobs.search'
assert.deepEqual(listCopiesNow(hirebase, true, roles), openRolesCopies(hirebase, true, roles))
assert.equal(listCopiesNow('crawl4ai.google.serp.maps', true, roles), roles, 'any other list job: as it was')

// The Maps search's columns: its bindings, while Searches has them (any capitals).
const cols = (inputs: Record<string, { column: string } | { value: string }>, have: string[]) =>
  searchColumnsOf(inputs, have)
assert.deepEqual(cols({ query: { column: 'Kind' }, location: { column: 'place' } }, ['Kind', 'Place', 'Found']),
  { search: 'Kind', area: 'Place' })
assert.deepEqual(cols({ query: { column: 'Search' }, location: { column: 'Area' } }, ['Area']),
  { search: null, area: 'Area' }, 'a deleted Search is left alone')
assert.deepEqual(cols({ query: { value: 'plumbers' } }, ['Search', 'Area']), { search: null, area: null })

// Another country's name alone is a place in this one; after a comma, that country.
for (const place of ['Georgia', 'Jordan', 'Lebanon', 'Panama']) {
  assert.equal(areaIn(place, 'US', 'United States'), `${place}, United States`, place)
}
assert.equal(areaIn('Tbilisi, Georgia', 'US', 'United States'), 'Tbilisi, Georgia')
assert.equal(areaIn('Georgia', 'GE', 'Georgia'), 'Georgia', 'the table\'s own country alone')
assert.equal(areaIn('Panama City, Panama', 'US', 'United States'), 'Panama City, Panama')

// A Searches row made ready: an empty Search takes the business, an area the country; a run's mark is left alone.
const plumbers = { business: 'plumbers', country: 'US' }
assert.deepEqual(readySearch({ search: '', area: 'Austin' }, plumbers),
  { search: 'plumbers', area: 'Austin, United States' })
for (const mark of ['⏳ Processing...', '❌ Failed: x', '⏭️ Condition not met', '➕ 3 rows added']) {
  assert.equal(readySearch({ search: '', area: mark }, plumbers), null, `Area ${mark}`)
  assert.deepEqual(readySearch({ search: mark, area: 'Austin' }, plumbers), { area: 'Austin, United States' },
    `Search ${mark}`)
}

console.log('All list-day-copy checks passed.')
passed()
