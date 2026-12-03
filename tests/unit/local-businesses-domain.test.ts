// A local business table's pure parts: the Domain formula in the real formula sandbox (the website's host without
// www; empty for no website, a social or link page, or a host with no dot), the Facebook link and Instagram link
// formulas (the page Contacts found, else the Website when it is that page), the table's name, and the Matches
// view's conditions. server/src is type:commonjs → default-import + destructure under tsx.
import refsMod from '../../server/src/lib/formula/refs'
import cellsMod from '../../server/src/lib/formula/cells'
import sandboxMod from '../../server/src/lib/formula/sandbox'
import specMod from '../../server/src/lib/local/spec'
import namesMod from '../../server/src/lib/local/names'
const { compileFormula } = refsMod as typeof import('../../server/src/lib/formula/refs')
const { formulaRow } = cellsMod as typeof import('../../server/src/lib/formula/cells')
const { FormulaSandbox } = sandboxMod as typeof import('../../server/src/lib/formula/sandbox')
const { DOMAIN_FORMULA, FACEBOOK_LINK_FORMULA, INSTAGRAM_LINK_FORMULA, matchesWhere } = specMod as
  typeof import('../../server/src/lib/local/spec')
const { localTableBase } = namesMod as typeof import('../../server/src/lib/local/names')

let failures = 0
function check(label: string, cond: boolean, got?: unknown) {
  if (cond) console.log('ok  ', label)
  else { failures++; console.log('FAIL', label, got === undefined ? '' : JSON.stringify(got)) }
}

async function run(formula: string, columns: string[], rows: string[][]): Promise<string[]> {
  const compiled = compileFormula(formula, columns)
  const sb = await FormulaSandbox.open(compiled)
  try {
    const r = sb.runRows(rows.map(cells => formulaRow(cells)), 1000)
    if (r.closed) throw new Error('The formula engine closed this formula before it answered.')
    return r.outcomes.map(o => (o.ok ? o.value : `ERR ${o.error}`))
  } finally { sb.dispose() }
}
const domains = (websites: string[]) => run(DOMAIN_FORMULA, ['Website'], websites.map(w => [w]))

async function main() {
  const got = await domains([
    'https://www.harbourplumbing.example/', 'http://Shop.Example.com.au/contact?x=1', 'bayplumbing.example',
    'https://user@www.example.org:8080/a', 'https://www.facebook.com/someplumber', 'https://m.facebook.com/x',
    'https://linktr.ee/plumber', 'https://instagram.com/p', '', 'localhost', 'not a website',
    'https://sites.example.wixsite.com/plumber',
  ])
  check('a website\'s host without www, lower case', got[0] === 'harbourplumbing.example'
    && got[1] === 'shop.example.com.au' && got[2] === 'bayplumbing.example' && got[3] === 'example.org', got)
  check('a social or link page reads empty', got.slice(4, 8).every(d => d === ''), got.slice(4, 8))
  check('no website, or one without a dot, reads empty', got[8] === '' && got[9] === '' && got[10] === '', got)
  check('a site on a site builder keeps its own host', got[11] === 'sites.example.wixsite.com', got[11])

  // The refs as the stored formula names them: found column first, then Website (compileFormula's order).
  const fb = await run(FACEBOOK_LINK_FORMULA, ['Facebook', 'Website'], [
    ['https://www.facebook.com/found', 'https://www.plumber.example/'], ['', 'https://m.facebook.com/plumber'],
    ['', 'https://fb.me/plumber'], ['', 'https://www.plumber.example/'], ['', ''],
    ['', 'https://notfacebook.com/x'],
  ])
  check('Facebook link: the page found, else a Facebook Website, else empty', JSON.stringify(fb) === JSON.stringify([
    'https://www.facebook.com/found', 'https://m.facebook.com/plumber', 'https://fb.me/plumber', '', '', '']), fb)
  const ig = await run(INSTAGRAM_LINK_FORMULA, ['Instagram', 'Website'], [
    ['', 'https://instagram.com/plumber/'], ['https://www.instagram.com/found/', ''], ['', 'https://facebook.com/x'],
  ])
  check('Instagram link: likewise', JSON.stringify(ig) === JSON.stringify([
    'https://instagram.com/plumber/', 'https://www.instagram.com/found/', '']), ig)

  check('the table\'s name', localTableBase('plumbers', ['Sydney, Australia'], 120) === 'Local: plumbers in Sydney'
    && localTableBase('cafes', ['Leeds, United Kingdom', 'York', 'Hull'], 120) === 'Local: cafes in Leeds and 2 more '
    + 'areas' && localTableBase('x'.repeat(200), ['a'], 50).length === 50)
  check('Matches: no website, rating and reviews, only as given',
    JSON.stringify(matchesWhere({ noWebsite: true, minRating: 4.5, minReviews: 20 })) === JSON.stringify([
      { column: 'Domain', operator: 'empty' }, { column: 'Rating', operator: 'gte', value: '4.5' },
      { column: 'Review count', operator: 'gte', value: '20' }])
    && matchesWhere({ noWebsite: false, minRating: null, minReviews: null }).length === 0)

  if (failures) { console.log(`\n${failures} check(s) failed`); process.exit(1) }
  console.log('\nall local-businesses-domain checks passed')
  process.exit(0)
}
void main()
