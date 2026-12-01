import React, { useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { Loader2 } from 'lucide-react'
import { Modal, ModalBody, ModalFooter, ModalFrame } from '@/components/Modal'
import { hiringAPI, type HiringBuyer, type HiringView } from '@/utils/api/hiring'
import type { ColumnRunEstimate } from '@/utils/api/column-runs'
import { ColumnRunEstimateView } from '@/components/column-runs/ColumnRunEstimateView'
import { moneyUp } from '@/lib/enrich-format'

// Find buyers (server services/hiring-buyer.ts): who to look for at each company without a buyer yet ("Who buys?":
// the titles the table uses, or ones from its roles the first time), what it costs, then the run with that cost as
// its most. The cost is a pure read, so it shows as the dialog opens; it doesn't depend on the titles (one person a
// company whatever they are), so editing them keeps it. Turning catch-all emails on prices it again: it also takes
// the companies whose buyer's only email was a catch-all one, searched and paid for again. Only Find buyers adds the
// columns to Companies.
const errorOf = (err: any, fallback: string): string => err?.response?.data?.error || fallback
const ADDS = 'Buyer search, Buyer, Buyer title, Buyer LinkedIn, Buyer email search, Buyer email and Buyer email status'

export const HiringBuyersDialog: React.FC<{ v: HiringView; onClose: () => void; onChanged: () => void }> =
  ({ v, onClose, onChanged }) => {
    const [buyer, setBuyer] = useState<HiringBuyer | null>(null)
    const [titles, setTitles] = useState('')
    const [catchAll, setCatchAll] = useState(false)
    const [e, setEstimate] = useState<ColumnRunEstimate | null>(null)
    const [again, setAgain] = useState(0)
    const [error, setError] = useState<string | null>(null)
    const [busy, setBusy] = useState<'pricing' | 'starting' | null>(null)
    // The page passes a new onChanged each render: read through a ref, so a reload never reopens the dialog's reads.
    const changed = useRef(onChanged)
    changed.current = onChanged

    const price = useCallback(async (forTitles: string, forCatchAll: boolean) => {
      setBusy('pricing')
      setError(null)
      try {
        const out = await hiringAPI.findBuyers(v.id, { titles: forTitles, estimateOnly: true, catchAll: forCatchAll })
        if ('estimate' in out) { setEstimate(out.estimate); setAgain(out.again) }
      } catch (err: any) {
        // An estimate for other choices isn't the most of this run.
        setEstimate(null)
        setError(errorOf(err, "Couldn't work out what it costs."))
      } finally {
        setBusy(null)
      }
    }, [v.id])

    useEffect(() => {
      let live = true
      hiringAPI.buyer(v.id).then(b => {
        if (!live) return
        setBuyer(b)
        setCatchAll(b.catchAll)
        const start = (b.added ? b.titles : b.starting).join(', ')
        setTitles(start)
        if (start) void price(start, b.catchAll)
      }).catch((err: any) => {
        toast.error(errorOf(err, "Couldn't read the hiring table."))
        if (live) onClose()
      })
      return () => { live = false }
    }, [v.id, onClose, price])

    const start = async (most: number) => {
      setBusy('starting')
      setError(null)
      try {
        await hiringAPI.findBuyers(v.id, { titles, estimateOnly: false, maxCostUsd: most, catchAll })
        toast.success('Finding buyers. Buyer and Buyer email fill in on Companies as they are found.')
        changed.current()
        onClose()
      } catch (err: any) {
        const data = err?.response?.data
        setError(errorOf(err, "Couldn't start finding buyers."))
        // It could cost more now: show the new estimate to confirm.
        if (data?.over_ceiling && data.estimate) setEstimate(data.estimate)
        setBusy(null)
      }
    }

    const [low, high] = e ? [moneyUp(e.low_usd), moneyUp(e.high_usd)] : ['', '']
    return (
      <Modal isOpen onClose={() => { if (!busy) onClose() }} panelClassName="max-w-lg w-full">
        <ModalFrame testId="hiring-buyers">
          <h3 className="shrink-0 px-6 pt-6 text-title text-gray-900">Find buyers</h3>
          <ModalBody className="px-6 pt-3 pb-6 space-y-3">
            {!buyer ? (
              <p className="flex items-center gap-2 text-sm text-gray-600">
                <Loader2 className="h-4 w-4 animate-spin" />Reading the table…
              </p>
            ) : (
              <>
                <p className="text-sm text-gray-700">
                  For each company on Companies without a buyer yet, the person it would buy through: someone holding
                  one of these titles there, with their LinkedIn and a work email that passed a check. One person per
                  company.
                </p>
                <label className="block text-sm text-gray-900">
                  Who buys?
                  <input className="input mt-1 w-full" value={titles} onChange={ev => setTitles(ev.target.value)}
                    placeholder="Head of Sales, VP Sales" data-testid="hiring-buyers-titles" disabled={!!busy} />
                  <span className="block text-xs text-gray-500 mt-1">Job titles, commas between them (at most 6).</span>
                </label>
                <label className="flex items-start gap-2 text-sm text-gray-900">
                  <input type="checkbox" className="mt-0.5" checked={catchAll} disabled={!!busy}
                    onChange={ev => {
                      setCatchAll(ev.target.checked)
                      if (titles.trim()) void price(titles, ev.target.checked)
                    }} data-testid="hiring-buyers-catch-all" />
                  <span>
                    Also keep catch-all emails
                    <span className="block text-xs text-gray-500">
                      Some companies accept mail to any address, so a check can&apos;t confirm the person&apos;s.
                      Keeping them finds more buyers; some of those emails may bounce.
                    </span>
                  </span>
                </label>
                {catchAll && again > 0 && e && (
                  <p className="text-sm text-gray-900" data-testid="hiring-buyers-again">
                    {again === 1 ? '1 company has' : `${again} companies have`} a buyer whose only email was a
                    catch-all one. Find buyers looks at {again === 1 ? 'it' : 'them'} again, and that search is paid
                    for again.
                  </p>
                )}
                {!buyer.added && <p className="text-xs text-gray-500">Find buyers adds {ADDS} to Companies.</p>}
                {e && <ColumnRunEstimateView state={{ loading: busy === 'pricing', result: e, error: null }} />}
              </>
            )}
          </ModalBody>
          {/* What the button costs, and why it didn't start, next to it: never scrolled out of view. */}
          <ModalFooter className="space-y-3">
            {buyer && e && (
              <p className="text-sm text-gray-900" data-testid="hiring-buyers-cost">
                {low === high ? high : `${low} to ${high}`} from your treg balance, never more: it stops at {high}.
                A company with no one holding these titles costs nothing.
              </p>
            )}
            {error && <p className="text-sm text-red-600" data-testid="hiring-buyers-error">{error}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="btn-secondary disabled:opacity-50" disabled={!!busy}
                onClick={onClose}>Cancel</button>
              {e ? (
                <button type="button" className="btn-primary disabled:opacity-50" data-testid="hiring-buyers-go"
                  disabled={!!busy || !titles.trim()} onClick={() => void start(e.high_usd)}>
                  {busy === 'starting' ? 'Starting…' : 'Find buyers'}</button>
              ) : (
                <button type="button" className="btn-primary disabled:opacity-50" data-testid="hiring-buyers-price"
                  disabled={!!busy || !buyer || !titles.trim()} onClick={() => void price(titles, catchAll)}>
                  {busy === 'pricing' ? 'Working it out…' : 'Show the cost'}</button>
              )}
            </div>
          </ModalFooter>
        </ModalFrame>
      </Modal>
    )
  }
