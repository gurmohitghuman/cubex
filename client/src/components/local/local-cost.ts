import { moneyUp } from '../../lib/enrich-format'

// The Find local businesses dialog's cost line, for each way of finding businesses. Amounts are rounded up, so the
// most never reads as less than it is.
const n = (x: number) => x.toLocaleString('en-US')

// Up to 100 a place: one search an area.
export function areasCostLine(areas: number, perSearch: number, mostUsd: number): string {
  return `Finding up to ${n(perSearch * areas)} businesses costs at most ${moneyUp(mostUsd)} from your treg balance. `
    + 'Research runs later, its cost shown first.'
}

// Every business in each city: each business with an email is paid, the rest are free; each city's search holds
// its most and gives back what it doesn't use.
export function citiesCostLine(cities: number, mostPerCity: number, leadUsd: number): string {
  const held = Math.round(leadUsd * mostPerCity * cities * 1e6) / 1e6
  return `Every business in ${n(cities)} ${cities === 1 ? 'city' : 'cities'}: ${moneyUp(leadUsd)} for each one with `
    + `an email, up to ${n(mostPerCity)} a city, the rest free. At most ${moneyUp(held)} is held from your treg `
    + 'balance and what isn\'t used comes back. Results come a few minutes later; research runs later, its cost '
    + 'shown first.'
}

// What a city search holds at most: its most businesses with an email.
export const cityHoldUsd = (leadUsd: number, mostPerCity: number): number =>
  Math.round(leadUsd * mostPerCity * 1e6) / 1e6
