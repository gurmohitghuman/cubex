import React from 'react'
import { moneyUp } from '@/lib/enrich-format'
import { LOCAL_STEPS, NEEDS_CONTACTS, type LocalOptions, type LocalStep } from '@/utils/api/local'

// The Find local businesses dialog's research steps: a box each, with its most a business costs and what it finds.
// A step that reads a social link (Facebook page, Instagram account, Meta ads) ticks Emails and socials too, and
// unticking that one unticks them.
const STEP_WORDS: Record<LocalStep, { label: string; hint: string }> = {
  contacts: { label: 'Emails and socials', hint: 'An email and the Facebook, Instagram and LinkedIn links from the '
    + 'business\'s website. Free when nothing is found.' },
  facebook: { label: 'Facebook page', hint: 'Followers and the page\'s email, from the page its website links to or '
    + 'its listed Facebook page.' },
  instagram: { label: 'Instagram account', hint: 'Followers and posts, found the same way.' },
  meta_ads: { label: 'Live Meta ads', hint: 'Whether its Facebook page runs ads now, and one of them.' },
  reviews: { label: 'Google reviews', hint: 'The 10 newest, into a Reviews sheet.' },
  maps_rank: { label: 'Maps rank', hint: 'Where it shows in Google Maps for its search, from its own spot.' },
}

export const LocalStepPicker: React.FC<{
  steps: LocalStep[]; onChange: (steps: LocalStep[]) => void; options: LocalOptions | null
}> = ({ steps, onChange, options }) => {
  const toggle = (s: LocalStep) => onChange(steps.includes(s)
    ? steps.filter(x => x !== s && !(s === 'contacts' && NEEDS_CONTACTS.includes(x)))
    : LOCAL_STEPS.filter(x => x === s || steps.includes(x) || (x === 'contacts' && NEEDS_CONTACTS.includes(s))))
  return (
    <div className="space-y-1.5">
      {LOCAL_STEPS.map(s => (
        <label key={s} className="flex items-start gap-2 text-sm text-gray-800">
          <input type="checkbox" className="mt-0.5 border-gray-300 text-cube-black focus:ring-black"
            checked={steps.includes(s)} aria-label={STEP_WORDS[s].label} onChange={() => toggle(s)} />
          <span>
            {STEP_WORDS[s].label}
            {options?.steps[s] != null
              && <span className="text-xs text-gray-500"> · {moneyUp(options.steps[s]!)} a business</span>}
            <span className="block text-xs text-gray-500">{STEP_WORDS[s].hint}</span>
          </span>
        </label>
      ))}
    </div>
  )
}
