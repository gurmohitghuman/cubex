// Unit test for the search listing of tools that answer later (services/enrich-catalog.ts searchTools): a card says
// it adds rows as the tool read in full does (its results tool's file), never from a waterfall of its job. The
// catalog is the mock treg's fixtures (treg's public catalog of 2026-12-02, slimmed), served by a stubbed fetch.
// No DB, no network.
import fs from 'node:fs'
import catalogMod from '../../server/src/services/enrich-catalog'
import tregCatalogMod from '../../server/src/lib/treg-catalog'
const { searchTools, getTool } = catalogMod as typeof import('../../server/src/services/enrich-catalog')
const { clearCatalogCache } = tregCatalogMod as typeof import('../../server/src/lib/treg-catalog')

let failures = 0
function check(label: string, cond: boolean) {
  if (cond) console.log('ok  ', label)
  else { failures++; console.log('FAIL', label) }
}

const dir = 'tests/mock-treg/fixtures/catalog'
const detailFile = (id: string) => `${dir}/endpoints/${id}.json`
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'))
const inline = 'cloro.ai-search.chatgpt.scrape.task'
const file = 'mapsdata.web.scrape.job.start'
// Search rows as treg lists them: the endpoint without its input schema (the mock treg's own search does the same).
const rows = [inline, file].map(id => {
  const ep = read(detailFile(id)).endpoint
  return { ...ep, input: { bodyType: ep.input?.bodyType } }
})

;(globalThis as { fetch: unknown }).fetch = async (url: string) => {
  const path = new URL(url).pathname
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
  if (path === '/catalog/search') return json(200, { results: rows, total: rows.length })
  if (path === '/catalog/platforms') return json(200, read(`${dir}/platforms.json`))
  const id = decodeURIComponent(path.replace('/catalog/endpoints/', ''))
  return fs.existsSync(detailFile(id)) ? json(200, read(detailFile(id))) : json(404, { detail: 'unknown endpoint' })
}

clearCatalogCache()
const found = await searchTools('scrape')
const listed = 'ok' in found ? found.ok : []
const card = (id: string) => listed.find(t => t.id === id)
check('both tools are listed', !!card(inline) && !!card(file))
check('both answer later', card(inline)?.answersLater === true && card(file)?.answersLater === true)
check('a results file adds rows', card(file)?.addsRows === true)
check('results in the answer fill the row', card(inline)?.addsRows === false)
const full = await getTool(inline)
check('even when the tool read in full has a list', 'ok' in full && full.ok.list !== null && !full.ok.async?.file)

if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1) }
console.log('\nall enrich-async-search checks passed')
