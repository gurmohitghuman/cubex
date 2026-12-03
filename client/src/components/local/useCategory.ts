import { useEffect, useState } from 'react'
import { localAPI, type CategoryCheck } from '@/utils/api/local'
import { useTypedReads } from '@/hooks/useTypedReads'

export type CategoryState =
  | { state: 'empty' } | { state: 'checking' } | { state: 'done'; check: CategoryCheck } | { state: 'error' }

// The Google Maps category the kind of business typed is, for every business in each city (a free check on treg):
// read a pause after the last key (lib/typedReads.ts), "checking" from the first. An error reads as no check: the
// table can still be made, and the server checks again.
export function useCategory(words: string, country: string, active: boolean): CategoryState {
  const [result, setResult] = useState<CategoryState>({ state: 'empty' })
  const ask = useTypedReads<CategoryCheck>(a =>
    setResult(a.ok ? { state: 'done', check: a.value } : { state: 'error' }))
  useEffect(() => {
    const text = words.trim()
    if (!active || !text) { setResult({ state: 'empty' }); ask('', null); return }
    setResult({ state: 'checking' })
    ask(`${country}\n${text}`, signal => localAPI.category(text, country, signal))
  }, [words, country, active, ask])
  return result
}
