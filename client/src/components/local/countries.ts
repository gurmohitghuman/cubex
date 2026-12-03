// The countries the Find local businesses dialog offers, shipped with the app so the dialog never waits on the
// server for them: ISO 3166-1's two-letter codes plus XK (Kosovo), the same list the server checks a country against
// (server lib/local/countries.ts; tests/unit/local-countries.test.ts keeps the two the same), named in English by
// the browser. The first pick is the browser's own country when it's there, else the United States.
export interface Country { code: string; name: string }

export const COUNTRY_CODES: readonly string[] = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ '
  + 'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO '
  + 'FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE '
  + 'JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO '
  + 'MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW '
  + 'PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM '
  + 'TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'
).split(' ')

let list: Country[] | null = null
// Every country, sorted by its English name (a browser that can't name one shows its letters).
export function countryList(): Country[] {
  if (list) return list
  let names: Intl.DisplayNames | null = null
  try { names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' }) } catch { /* no names */ }
  list = COUNTRY_CODES.map(code => ({ code, name: names?.of(code) ?? code }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'))
  return list
}

export function browserCountry(countries: Country[]): string {
  try {
    const region = new Intl.Locale(navigator.language).maximize().region
    if (region && countries.some(c => c.code === region)) return region
  } catch { /* no locale: the first pick is the United States */ }
  return 'US'
}
