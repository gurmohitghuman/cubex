import React, { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { Loader2 } from 'lucide-react'
import { Modal, ModalBody, ModalFooter, ModalFrame } from '@/components/Modal'
import { localAPI, type FindBusinessesEstimate, type LocalView } from '@/utils/api/local'
import { moneyUp } from '@/lib/enrich-format'

// Find businesses: what it costs first (a pure read, free), then the Google Maps search on every row of Searches
// when the person says so, adding only businesses never found before, with the estimate's most as its limit. The
// cost is shown rounded up, so the most never reads as less than it is. `firstError`: why the search the table
// was made with didn't start (shown until the next try).
const plural = (n: number, w: string, ws = `${w}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? w : ws}`

export const FindBusinessesDialog: React.FC<{
  v: LocalView; onClose: () => void; onStarted: () => void; firstError?: string | null
}> = ({ v, onClose, onStarted, firstError = null }) => {
  const [e, setE] = useState<FindBusinessesEstimate | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(firstError)
  // Asked again when the start is refused for costing more than the estimate shown.
  const [asked, setAsked] = useState(0)
  useEffect(() => {
    let live = true
    localAPI.estimate(v.id).then(x => { if (live) setE(x) }).catch((err: any) => {
      if (live) setError(err?.response?.data?.error || "Couldn't work out what finding businesses costs.")
    })
    return () => { live = false }
  }, [v.id, asked])

  const find = async (most: number) => {
    setBusy(true)
    setError(null)
    try {
      await localAPI.find(v.id, most)
      toast.success('Finding businesses. They fill in as they come.')
      onStarted()
      onClose()
    } catch (err: any) {
      const data = err?.response?.data
      setError(data?.error || "Couldn't start finding businesses.")
      if (data?.over_ceiling) { setE(null); setAsked(n => n + 1) }
      setBusy(false)
    }
  }

  const [low, high] = e ? [moneyUp(e.lowUsd), moneyUp(e.highUsd)] : ['', '']
  return (
    <Modal isOpen onClose={() => { if (!busy) onClose() }} panelClassName="max-w-md w-full">
      <ModalFrame testId="local-find-confirm">
        <h3 className="shrink-0 px-6 pt-6 text-title text-gray-900">Find businesses</h3>
        <ModalBody className="px-6 pt-3 pb-6 space-y-3">
          {!e ? (
            !error && (
              <p className="flex items-center gap-2 text-sm text-gray-600">
                <Loader2 className="h-4 w-4 animate-spin" />Working out what it costs…
              </p>
            )
          ) : (
            <p className="text-sm text-gray-700">
              Searches Google Maps for {plural(e.searches, 'area')} on Searches, adding up to
              {` ${plural(e.businessesUpTo, 'business', 'businesses')}`}. Only businesses never found before are added,
              so running it again later finds what&apos;s new. For more, add an Area row on Searches first: the kind
              of business and the country are filled in.
            </p>
          )}
        </ModalBody>
        <ModalFooter className="space-y-3">
          {e && (
            <p className="text-sm text-gray-900" data-testid="local-find-cost">
              {low === high ? high : `${low} to ${high}`} from your treg balance, never more: it stops at {high}.
            </p>
          )}
          {error && <p className="text-sm text-red-600" role="alert" data-testid="local-find-error">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="btn-secondary disabled:opacity-50" disabled={busy}
              onClick={onClose}>Cancel</button>
            <button type="button" className="btn-primary disabled:opacity-50" onClick={() => e && void find(e.highUsd)}
              disabled={busy || !e || !e.priceKnown || e.searches === 0} data-testid="local-find-go">
              {busy ? 'Starting…' : 'Find businesses'}</button>
          </div>
        </ModalFooter>
      </ModalFrame>
    </Modal>
  )
}
