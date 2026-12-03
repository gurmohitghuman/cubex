import React from 'react'
import { Loader2 } from 'lucide-react'
import { moneyUp } from '@/lib/enrich-format'
import { LOCAL_CITY_MOSTS } from '@/lib/constants'
import type { CategoryState } from './useCategory'
import { cityHoldUsd } from './local-cost'

// Every business in each city, in the Find local businesses dialog: the Google Maps category the kind of business
// becomes (checked free as it is typed; a word that isn't one offers categories to pick, and one few businesses in
// the country use offers the ones they do), and the most businesses with an email a city search buys.
export const CategoryLine: React.FC<{
  check: CategoryState; picked: string | null; onPick: (category: string) => void
}> = ({ check, picked, onPick }) => {
  if (check.state === 'empty') return null
  if (check.state === 'checking') {
    return (
      <p className="flex items-center gap-1.5 text-xs text-gray-500 mt-1">
        <Loader2 className="h-3 w-3 animate-spin" />Checking the Google Maps category…
      </p>
    )
  }
  if (check.state === 'error' || !check.check.checked) {
    return (
      <p className="text-xs text-gray-500 mt-1" data-testid="local-category">Google Maps&apos; categories
        can&apos;t be checked right now. Try again in a moment.</p>
    )
  }
  const c = check.check
  const choices = c.category ? (c.rare ? c.alternatives : []) : c.suggestions
  return (
    <div className="mt-1 text-xs text-gray-600" data-testid="local-category">
      {c.category
        ? <p>Google Maps category: <span className="font-medium text-gray-900">{picked ?? c.category}</span>
          {c.rare && choices.length > 0 ? '. Few businesses here use it; these are more common:' : ''}</p>
        : <p>{c.not ? `"${c.not}" isn't a Google Maps category.` : 'Not a Google Maps category.'}
          {choices.length > 0 ? ' Pick one:' : ' Try the word for one business, such as Plumber.'}</p>}
      {choices.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-1">
          {choices.map(s => (
            <button key={s} type="button" onClick={() => onPick(s)} aria-pressed={picked === s}
              className={`px-2 py-0.5 rounded border ${picked === s ? 'border-cube-black bg-gray-100 text-gray-900'
                : 'border-gray-300 text-gray-700'}`}>{s}</button>
          ))}
        </div>
      )}
    </div>
  )
}

export const MostPerCity: React.FC<{ most: number; onChange: (most: number) => void; leadUsd: number | null }> =
  ({ most, onChange, leadUsd }) => (
    <select className="input w-full" value={most} onChange={e => onChange(Number(e.target.value))}
      aria-label="Most businesses with an email, each city">
      {LOCAL_CITY_MOSTS.map(m => (
        <option key={m} value={m}>
          {m.toLocaleString('en-US')} with an email
          {leadUsd !== null ? ` (at most ${moneyUp(cityHoldUsd(leadUsd, m))} a city)` : ''}
        </option>
      ))}
    </select>
  )
