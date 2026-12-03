import { api } from './client'
import type { Table } from './types'

// Local business tables (server routes/local-businesses.ts, services/local-*.ts).
const noServerToast = { skipServerErrorToast: true } as const

export type LocalStep = 'contacts' | 'facebook' | 'instagram' | 'meta_ads' | 'reviews' | 'maps_rank'
export const LOCAL_STEPS: LocalStep[] = ['contacts', 'facebook', 'instagram', 'meta_ads', 'reviews', 'maps_rank']
// Steps that read a link Contacts finds: picking one sets Contacts up too (server lib/local/names.ts).
export const NEEDS_CONTACTS: LocalStep[] = ['facebook', 'instagram', 'meta_ads']

// What one Maps search costs at most, what a city search holds for each business with an email, and each step a
// business (null: no known price, or can't be set up now).
export interface LocalOptions {
  searchUsd: number | null; cityLeadUsd: number | null; steps: Record<LocalStep, number | null>
}
// How a table finds its businesses: up to 100 a place, or every business in each city (server migration 080).
export type LocalMode = 'areas' | 'cities'
export interface LocalView {
  id: string; table_id: string; mode: LocalMode; business: string; category: string | null; country: string
  searches_sheet_id: string
  businesses_sheet_id: string | null; reviews_sheet_id: string | null; steps: LocalStep[]
  filters: { no_website: boolean; min_rating: number | null; min_reviews: number | null }
  created_at: string
  // The table's sheets in the trash (the sheet read's banner view only): the banner doesn't link to them.
  in_trash?: string[]
}
export interface LocalInput {
  business: string; areas: string[]; country: string; steps: LocalStep[]
  noWebsite?: boolean; minRating?: number | null; minReviews?: number | null
  everyBusiness?: boolean; category?: string | null; mostPerCity?: number
}
// A city table's: businessesUpTo null (every business), emailsUpTo, the most a city and the cities not known.
export interface FindBusinessesEstimate {
  mode: LocalMode; column: string; searches: number; businessesUpTo: number | null; lowUsd: number; highUsd: number
  priceKnown: boolean; emailsUpTo: number | null; mostPerCity: number | null; unknownCities: string[]
}
// The Google Maps category typed words are (a free check): checked false when it couldn't be made now.
export type CategoryCheck = { checked: false } | {
  checked: true; category: string | null; suggestions: string[]; rare: boolean; alternatives: string[]
  // Words with commas: the first that isn't a category (its suggestions are the whole list with it swapped).
  not?: string
}

const timeZone = (): string | undefined => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone } catch { return undefined }
}

export const localAPI = {
  options: (): Promise<LocalOptions> => api.get('/local-businesses/options', noServerToast).then(res => res.data),
  create: (input: LocalInput): Promise<Table & { sheetId: string; local: LocalView }> =>
    api.post('/local-businesses', input, { ...noServerToast, timeout: 60_000 }).then(res => res.data),
  category: (words: string, country: string, signal?: AbortSignal): Promise<CategoryCheck> =>
    api.get('/local-businesses/category', { ...noServerToast, params: { words, country }, signal })
      .then(res => res.data),
  estimate: (id: string): Promise<FindBusinessesEstimate> =>
    api.post(`/local-businesses/${id}/find-businesses`, { estimateOnly: true }, noServerToast)
      .then(res => res.data.estimate),
  find: (id: string, maxCostUsd: number): Promise<{ day: string; run_id: string }> =>
    api.post(`/local-businesses/${id}/find-businesses`, { maxCostUsd, timeZone: timeZone() }, noServerToast)
      .then(res => res.data),
}
