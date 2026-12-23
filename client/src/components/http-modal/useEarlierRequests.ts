import { useMemo, useRef } from 'react'
import { requestPart } from './requestPart'
import { HTTPAPIConfig } from './types'

export interface EarlierRequests {
  hold: (request: Partial<HTTPAPIConfig>) => void
  list: () => Array<Partial<HTTPAPIConfig>>
  clear: () => void
}

// The requests this form held before: as it was opened, each one a template, a cURL command or an AI helper put in it,
// and each one "Ask AI to fix this" was asked about. Sent along the next time, so the server still knows a pasted key
// that a fix put where nothing says key, and hides it from the model (server lib/http-config-key-memory.ts). Kept
// while the form is open, in memory only: they hold the person's keys. fill: puts a whole request in the form, held.
export function useEarlierRequests(updateConfig: (request: Partial<HTTPAPIConfig>) => void) {
  const held = useRef(new Map<string, Partial<HTTPAPIConfig>>())
  const earlier: EarlierRequests = useMemo(() => ({
    hold: request => {
      const part = requestPart(request as HTTPAPIConfig)
      const text = JSON.stringify(part)
      // Oldest first, and each one stays where it was first held: the server reads one with what those before it say.
      if (!held.current.has(text)) held.current.set(text, part)
    },
    list: () => [...held.current.values()],
    clear: () => held.current.clear(),
  }), [])
  const fill = (request: Partial<HTTPAPIConfig>) => { earlier.hold(request); updateConfig(request) }
  return { earlier, fill }
}
