import React, { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Loader2, MapPin } from 'lucide-react'
import { Modal, ModalBody, ModalFooter, ModalFrame } from '@/components/Modal'
import { localAPI, type LocalOptions, type LocalStep } from '@/utils/api/local'
import { moneyUp } from '@/lib/enrich-format'
import { LOCAL_MAX_AREAS, LOCAL_PER_SEARCH } from '@/lib/constants'
import { browserCountry, countryList } from './countries'
import { LocalStepPicker } from './LocalStepPicker'

// "Find local businesses": a new table of the businesses Google Maps finds for a kind of business in one or more
// areas, with the research steps you tick set up and not run. One press makes the table and starts the search, at
// the cost the footer shows; the table opens on Businesses. If the search can't start, the table opens on Find
// businesses, which says why and asks again.
interface Props { isOpen: boolean; onClose: () => void }

const RATINGS = [3.5, 4, 4.5]
const linesOf = (text: string) => [...new Set(text.split(/\n|;/).map(s => s.trim()).filter(Boolean))]

export const LocalDialog: React.FC<Props> = ({ isOpen, onClose }) => {
  const navigate = useNavigate()
  const [options, setOptions] = useState<LocalOptions | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [business, setBusiness] = useState('')
  const [where, setWhere] = useState('')
  // The countries come with the app: picked at once, whatever the options read does.
  const countries = countryList()
  const [country, setCountry] = useState(() => browserCountry(countries))
  const [steps, setSteps] = useState<LocalStep[]>(['contacts'])
  const [noWebsite, setNoWebsite] = useState(false)
  const [minRating, setMinRating] = useState<number | null>(null)
  const [minReviews, setMinReviews] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!isOpen) return
    localAPI.options().then(setOptions).catch(e => {
      setLoadError(e?.response?.data?.error || "Can't reach treg's catalog right now.")
    })
  }, [isOpen])

  const areas = linesOf(where)
  const reviews = minReviews.trim() === '' ? null : Number(minReviews)
  const most = options?.searchUsd != null ? Math.round(options.searchUsd * areas.length * 1e6) / 1e6 : null
  // Options read (or treg's catalog out of reach): the person can go on; with no price the table opens on Find
  // businesses, which shows the cost before anything is searched.
  const ready = options !== null || loadError !== null
  const problem = !business.trim() ? 'Say what kind of business.'
    : areas.length === 0 ? 'Say where.'
    : areas.length > LOCAL_MAX_AREAS ? `At most ${LOCAL_MAX_AREAS} areas at a time.`
    : reviews !== null && !(Number.isInteger(reviews) && reviews >= 0) ? 'At least N reviews: a whole number.' : null

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (problem || busy || !ready) return
    setBusy(true)
    setError(null)
    let made: Awaited<ReturnType<typeof localAPI.create>>
    try {
      made = await localAPI.create({ business: business.trim(), areas, country, steps, noWebsite, minRating,
        minReviews: reviews })
    } catch (err: any) {
      setError(err?.response?.data?.error || "Couldn't make the table.")
      setBusy(false)
      return
    }
    const open = (state: object | null) => {
      onClose()
      navigate(`/table/${made.id}/${made.sheetId}`, { state })
    }
    // The search starts at the most shown here; anything else opens Find businesses, which shows the cost again.
    try {
      const est = await localAPI.estimate(made.local.id)
      if (most === null || !est.priceKnown || Math.round(est.highUsd * 1e6) > Math.round(most * 1e6)) {
        throw new Error('price')
      }
      await localAPI.find(made.local.id, est.highUsd)
      open(null)
    } catch (err: any) {
      open({ localFind: made.local.id, localFindError: err?.response?.data?.error ?? null })
    }
  }

  return (
    <Modal isOpen={isOpen} onClose={() => { if (!busy) onClose() }} panelClassName="max-w-lg w-full">
      <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col" data-testid="local-dialog">
        <ModalFrame>
          <div className="shrink-0 px-6 pt-6 pb-3 flex items-center gap-3 border-b border-gray-200">
            <div className="w-10 h-10 bg-cube-black flex items-center justify-center">
              <MapPin className="h-5 w-5 text-white" />
            </div>
            <div>
              <h3 className="text-title text-gray-900">Find local businesses</h3>
              <p className="text-xs text-gray-500">From Google Maps: name, phone, website, rating and more, up to
                {` ${LOCAL_PER_SEARCH}`} for each area.</p>
            </div>
          </div>
          <ModalBody className="px-6 py-4 space-y-4">
            <Field label="What kind of business">
              <input className="input w-full" value={business} onChange={e => setBusiness(e.target.value)} autoFocus
                aria-label="What kind of business" placeholder="plumbers" maxLength={100} />
            </Field>
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <Field label="Where" hint="A town, suburb or neighbourhood. More than one: one a line.">
                  <textarea className="input w-full" rows={2} value={where} onChange={e => setWhere(e.target.value)}
                    aria-label="Where" placeholder="Sydney" />
                </Field>
              </div>
              <Field label="Country">
                <select className="input w-full" value={country} onChange={e => setCountry(e.target.value)}
                  aria-label="Country">
                  {countries.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
                </select>
              </Field>
            </div>
            <Field label="Research each business (optional)" hint="Set up now, run later with Research, on the
              businesses you pick. Prices are the most a business costs. Emails and socials needs the business's own
              website, not a Facebook or Instagram page. Facebook, Instagram and Meta ads need its page: the website
              when it is one, or the link Emails and socials finds. A business without it is skipped, free.">
              <LocalStepPicker steps={steps} onChange={setSteps} options={options} />
            </Field>
            <Field label="Matches (optional)" hint="A view of the businesses that pass these. Free.">
              <label className="flex items-center gap-2 text-sm text-gray-800 mb-2">
                <input type="checkbox" className="border-gray-300 text-cube-black focus:ring-black" checked={noWebsite}
                  onChange={e => setNoWebsite(e.target.checked)} aria-label="Only businesses with no website" />
                Only businesses with no website
              </label>
              <div className="grid grid-cols-2 gap-3">
                <select className="input w-full" value={minRating ?? ''} aria-label="Rated at least"
                  onChange={e => setMinRating(e.target.value ? Number(e.target.value) : null)}>
                  <option value="">Any rating</option>
                  {RATINGS.map(r => <option key={r} value={r}>Rated {r} or more</option>)}
                </select>
                <input className="input w-full" inputMode="numeric" value={minReviews} placeholder="At least N reviews"
                  onChange={e => setMinReviews(e.target.value)} aria-label="At least this many reviews" />
              </div>
            </Field>
          </ModalBody>
          <ModalFooter className="space-y-3">
            <p className="text-xs text-gray-600" data-testid="local-cost">
              {problem ?? (loadError ? `${loadError} Find businesses makes the table, then shows the cost first.`
                : !options ? 'Reading what a search costs…'
                  : most === null ? 'treg doesn\'t say what a search costs right now. Find businesses makes the '
                    + 'table, then shows the cost before anything is searched.'
                    : `Finding up to ${(LOCAL_PER_SEARCH * areas.length).toLocaleString('en-US')} businesses costs `
                      + `at most ${moneyUp(most)} from your treg balance. Research runs later, its cost shown first.`)}
            </p>
            {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
            <div className="flex flex-wrap justify-end gap-3">
              <button type="button" onClick={onClose} disabled={busy} className="btn-secondary">Cancel</button>
              <button type="submit" disabled={!!problem || busy || !ready} data-testid="local-create"
                className="btn-primary disabled:opacity-50">
                {busy
                  ? (
                    <span className="flex items-center gap-2">
                      <Loader2 className="h-3 w-3 animate-spin" />Finding…
                    </span>
                  )
                  : 'Find businesses'}
              </button>
            </div>
          </ModalFooter>
        </ModalFrame>
      </form>
    </Modal>
  )
}

const Field: React.FC<{ label: string; hint?: string; children: React.ReactNode }> = ({ label, hint, children }) => (
  <div>
    <div className="text-sm font-medium text-gray-900 mb-1">{label}</div>
    {children}
    {hint && <p className="text-xs text-gray-500 mt-1">{hint}</p>}
  </div>
)
