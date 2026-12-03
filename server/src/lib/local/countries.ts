// The countries a local business table can search in (pure): ISO 3166-1's 249 officially assigned two-letter codes,
// plus XK (Kosovo, not assigned by ISO but used for it by the EU and others, and a place Google Maps searches). Intl
// alone also names codes that are no place to search (the EU, the UN, test codes, the Soviet Union). The app's
// Find local businesses dialog offers this same list from its own copy (client/src/components/local/countries.ts),
// which tests/unit/local-countries.test.ts keeps the same; the server still checks every country it is sent.
export const COUNTRY_CODES: readonly string[] = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ '
  + 'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO '
  + 'FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE '
  + 'JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO '
  + 'MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW '
  + 'PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM '
  + 'TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'
).split(' ');

const CODES = new Set(COUNTRY_CODES);

export const isCountryCode = (code: string): boolean => /^[A-Za-z]{2}$/.test(code) && CODES.has(code.toUpperCase());

// Letters people type for a country that aren't its ISO code: UK for the United Kingdom (GB).
const ALIASES: Record<string, string> = { UK: 'GB' };
// The country's code as typed, upper case, an alias read as its code.
export function countryCodeOf(typed: string): string {
  const code = typed.trim().toUpperCase();
  return ALIASES[code] ?? code;
}
