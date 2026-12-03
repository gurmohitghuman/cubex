import React, { useCallback, useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { MapPin } from 'lucide-react'
import type { SheetData } from '@/utils/api/types'
import type { LocalView } from '@/utils/api/local'
import { FindBusinessesDialog } from './FindBusinessesDialog'

// Above the grid of a local business table's sheets: what it searches, its sheets, Find businesses (the cost
// first), Research (Run columns on Businesses: each step's cost first, the Matches view's rows when it's on), and
// what to do next. A table whose first search didn't start opens on Find businesses, saying why.
type NavState = { localFind?: string; localFindError?: string | null; localResearch?: string } | null

export const LocalBanner: React.FC<{ v: LocalView; sheetId: string; onChanged: () => void; onResearch: () => void }> =
  ({ v, sheetId, onChanged, onResearch }) => {
    const navigate = useNavigate()
    const location = useLocation()
    const [finding, setFinding] = useState<{ error: string | null } | null>(null)
    const onBusinesses = sheetId === v.businesses_sheet_id
    useEffect(() => {
      const s = location.state as NavState
      // Research asked from another sheet opens once Businesses is the sheet shown.
      const find = s?.localFind === v.id, research = s?.localResearch === v.id && onBusinesses
      if (!find && !research) return
      navigate(location.pathname, { replace: true, state: null })
      if (find) setFinding({ error: s?.localFindError ?? null })
      else onResearch()
    }, [location.state, location.pathname, navigate, v.id, onBusinesses, onResearch])
    const close = useCallback(() => setFinding(null), [])
    // A sheet in the trash gets no link (nor Research, when it's Businesses).
    const live = (id: string | null) => (id && !v.in_trash?.includes(id) ? id : null)
    const businesses = live(v.businesses_sheet_id)
    const research = () => {
      if (onBusinesses) onResearch()
      else if (businesses) navigate(`/table/${v.table_id}/${businesses}`, { state: { localResearch: v.id } })
    }

    const sheets: Array<[string, string | null]> = [['Searches', live(v.searches_sheet_id)],
      ['Businesses', businesses], ['Reviews', live(v.reviews_sheet_id)]]
    const f = v.filters
    const filters = [f.no_website ? 'no website' : '', f.min_rating !== null ? `rated ${f.min_rating} or more` : '',
      f.min_reviews !== null ? `at least ${f.min_reviews.toLocaleString('en-US')} reviews` : ''].filter(Boolean)
    return (
      <div className="mx-4 mt-3 mb-1 border border-gray-200 bg-white rounded-lg px-4 py-3" data-testid="local-banner">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <MapPin className="h-4 w-4 text-gray-900" />
          <span className="text-sm font-semibold text-gray-900">Local businesses: {v.business}</span>
          {v.mode === 'cities' && <span className="text-xs text-gray-500">Every {v.category} in each city</span>}
          {filters.length > 0 && <span className="text-xs text-gray-500">Matches: {filters.join(', ')}</span>}
          <span className="flex flex-wrap items-center gap-1 text-xs">
            {sheets.filter((s): s is [string, string] => !!s[1]).map(([name, id]) => (
              <button key={id} type="button" disabled={id === sheetId} className={`px-2 py-0.5 rounded ${
                id === sheetId ? 'bg-gray-100 text-gray-900' : 'text-gray-600 underline'}`}
                onClick={() => navigate(`/table/${v.table_id}/${id}`)}>{name}</button>
            ))}
          </span>
          <span className="flex-1" />
          <button type="button" className="btn-secondary text-xs px-3 py-1" onClick={() => setFinding({ error: null })}
            data-testid="local-find">Find businesses…</button>
          {v.steps.length > 0 && businesses && (
            <button type="button" className="btn-secondary text-xs px-3 py-1" onClick={research}
              data-testid="local-research">Research…</button>
          )}
        </div>
        <p className="text-xs text-gray-600 mt-2" data-testid="local-next">
          {v.steps.length > 0
            ? 'Next: Research runs the steps on the businesses (the Matches view\'s, when it\'s on), its cost shown '
              + 'first. '
            : ''}
          {v.mode === 'cities'
            ? 'For more businesses, add a city row on Searches (its City and State), then Find businesses again: it '
              + 'searches only the cities not searched yet, and adds only new businesses.'
            : 'For more businesses, add an Area row on Searches, then Find businesses again: it fills in the kind of '
              + 'business and the country, and adds only new businesses.'}
        </p>
        {finding && <FindBusinessesDialog v={v} onClose={close} onStarted={onChanged} firstError={finding.error} />}
      </div>
    )
  }

// The banner when the open sheet is one of a local business table's.
export const SheetLocalBanner: React.FC<{ sheetData: SheetData | null; onChanged: () => void;
  onResearch: () => void }> = ({ sheetData, onChanged, onResearch }) => {
  const v = sheetData?.data.local
  const sheetId = sheetData?.sheet?.id
  if (!v || !sheetId) return null
  return <LocalBanner key={v.id} v={v} sheetId={sheetId} onChanged={onChanged} onResearch={onResearch} />
}
