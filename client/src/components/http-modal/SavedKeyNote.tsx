import React from 'react'
import { HTTPAPIConfig } from './types'
import { savedKeyUse, savedKeyWords, type AddedKeys } from './savedKeyUse'

// Under the AI assist bar: the saved keys its answer put in the request that the person didn't pick, and the website
// they would go to. It reads the form as it is, so it goes once the key is taken out.
export const SavedKeyNote: React.FC<{ added: AddedKeys | null; config: HTTPAPIConfig }> = ({ added, config }) => {
  const use = added && savedKeyUse(added, config)
  if (!use) return null
  return (
    <p className="border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 break-words" role="status"
      data-testid="saved-key-note">
      {savedKeyWords(use)}
    </p>
  )
}
