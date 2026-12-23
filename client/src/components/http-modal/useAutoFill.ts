import { useRef, useState } from 'react'
import { requestPart } from './requestPart'
import { addressOf, type AddedKeys } from './savedKeyUse'
import { HTTPAPIConfig } from './types'

export type SavedKeys = Pick<AddedKeys, 'names' | 'website'>

interface Args {
  // The form is on screen and its request isn't being tried: an answer can still go in.
  shown: boolean
  name: string
  setName: (name: string) => void
  // A column being edited keeps its name.
  editing: boolean
  updateConfig: (updates: Partial<HTTPAPIConfig>) => void
}

// Auto-fill's answer (AIAssistBar) can take minutes. It goes into the form as it is by then, the request and the
// fields it maps only; a new column's name too, unless one was typed meanwhile. It isn't used (false) when the form it
// was asked from is gone: another column's may be open, or its request may be on the review step or being tried, and
// "Run on all rows" would send one nobody saw an answer from. newForm: called for each opening. addedKeys: the saved
// keys the last answer put in (SavedKeyNote).
export function useAutoFill(args: Args) {
  const turn = useRef(0)
  const [addedKeys, setAddedKeys] = useState<AddedKeys | null>(null)
  const now = useRef(args)
  now.current = args
  const onAutoFill = () => {
    const [mine, name] = [turn.current, now.current.name]
    return (generated: HTTPAPIConfig, connectionName?: string, savedKeys?: SavedKeys): boolean => {
      const form = now.current
      if (turn.current !== mine || !form.shown) return false
      form.updateConfig(requestPart(generated))
      setAddedKeys(savedKeys?.names.length ? { ...savedKeys, address: addressOf(generated) } : null)
      if (connectionName && !form.editing && form.name === name) form.setName(connectionName)
      return true
    }
  }
  // A template or a pasted cURL command put another request in the form: what is in it isn't the AI's.
  const forgetKeys = () => setAddedKeys(null)
  return { onAutoFill, addedKeys, forgetKeys, newForm: () => { turn.current++; forgetKeys() } }
}
