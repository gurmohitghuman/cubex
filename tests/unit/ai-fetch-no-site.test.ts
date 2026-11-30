// Page reading opens only websites found in the row's cells of the columns the prompt names (lib/ai-web-tools.ts
// buildWebTools sends that list, empty included, and an empty list blocks every fetch). fetchFindsNoSite says when the
// rows checked give no site at all, so the estimate says so instead of every row failing quietly to read a page:
// run_ai_column's and REST's estimate_only (tokenStartAiRun), on a stand-in for OpenRouter (ai-spend-kit.ts).
import assert from 'node:assert/strict'
import { PRICED, startStandIn, world } from './ai-spend-kit'
import { passed } from './ends-on-its-own'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }

const stand = await startStandIn()
const w = await world()
const { db, uid, ok, sheetOf } = w
const { fetchFindsNoSite, FETCH_NO_SITE_NOTE } = await import('../../server/src/lib/ai-web-tools')
const { tokenStartAiRun } = await import('../../server/src/services/run-start-token')
stand.gets['/tools/openrouter:web_fetch'] = { data: { native_support: { models: [{ slug: PRICED }] } } }

await ok('page reading with no site in the named columns is told apart from one with a site', () => {
  const acme = [{ Company: 'Acme', Website: 'acme.com' }]
  assert.equal(fetchFindsNoSite('Summarize what /Company does', acme), true,
    'the prompt names a column with no website in it')
  assert.equal(fetchFindsNoSite('Summarize the company', [{ Website: 'acme.com' }]), true, 'it names no column at all')
  assert.equal(fetchFindsNoSite('Read /Website and summarize it', [{ Website: '' }, { Website: ' ' }]), true,
    'the named column is empty on every row checked')
  assert.equal(fetchFindsNoSite('Read /Website and summarize it', [{ Website: '' }, { Website: 'https://acme.com' }]),
    false, 'one row with a site is enough')
  assert.equal(fetchFindsNoSite('Read /website', [{ Website: 'www.acme.com/about' }]), false,
    'matched as the run matches')
  assert.equal(fetchFindsNoSite('Read /Website', []), false, 'no rows: nothing to say')
})

await ok('run_ai_column\'s estimate notes it when the named column has no site; naming the website column, or no page '
  + 'reading, drops it', async () => {
  const sid = sheetOf(3)
  db.prepare('UPDATE sheets SET column_order = ? WHERE id = ?').run(JSON.stringify(['name', 'Website']), sid)
  db.prepare(`UPDATE rows SET data = json_set(data, '$.Website', 'site' || row_index || '.example.com')
    WHERE sheet_id = ?`).run(sid)
  const caller = { userId: uid, tokenId: 'tok-no-site', scopes: new Set(['read', 'write', 'run']) }
  const noteOf = async (prompt: string, webFetch: boolean) => {
    const out = await tokenStartAiRun(caller, { sheet_id: sid, column_name: 'About', prompt, model: PRICED,
      web_fetch: webFetch, estimate_only: true })
    assert.ok('ok' in out, JSON.stringify(out))
    return (out.ok as unknown as { note: string }).note
  }
  assert.ok((await noteOf('Summarize what /name does', true)).includes(FETCH_NO_SITE_NOTE), 'a name holds no site')
  assert.ok(!(await noteOf('Summarize what /name does at /Website', true)).includes(FETCH_NO_SITE_NOTE),
    'the website column named')
  assert.ok(!(await noteOf('Summarize what /name does', false)).includes(FETCH_NO_SITE_NOTE), 'no page reading')
  assert.equal(db.prepare('SELECT COUNT(*) FROM ai_runs WHERE sheet_id = ?').pluck().get(sid), 0, 'only priced')
})

stand.close()
w.done()
console.log('ai-fetch-no-site: ok')
passed()
