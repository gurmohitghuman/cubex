import { api } from './client'
import type { Table } from './types'

// Local business tables (server routes/local-businesses.ts, services/local-*.ts).
const noServerToast = { skipServerErrorToast: true } as const

export type LocalStep = 'contacts' | 'facebook' | 'instagram' | 'meta_ads' | 'reviews' | 'maps_rank'
export const LOCAL_STEPS: LocalStep[] = ['contacts', 'facebook', 'instagram', 'meta_ads', 'reviews', 'maps_rank']
// Steps that read a link Contacts finds: picking one sets Contacts up too (server lib/local/names.ts).
export const NEEDS_CONTACTS: LocalStep[] = ['facebook', 'instagram', 'meta_ads']

// What one Maps search costs at most, and each step a business (null: no known price, or can't be set up now).
export interface LocalOptions { searchUsd: number | null; steps: Record<LocalStep, number | null> }
export interface LocalView {
  id: string; table_id: string; business: string; country: string; searches_sheet_id: string
  businesses_sheet_id: string | null; reviews_sheet_id: string | null; steps: LocalStep[]
  filters: { no_website: boolean; min_rating: number | null; min_reviews: number | null }
  created_at: string
  // The table's sheets in the trash (the sheet read's banner view only): the banner doesn't link to them.
  in_trash?: string[]
}
export interface LocalInput {
  business: string; areas: string[]; country: string; steps: LocalStep[]
  noWebsite?: boolean; minRating?: number | null; minReviews?: number | null
}
export interface FindBusinessesEstimate {
  column: string; searches: number; businessesUpTo: number; lowUsd: number; highUsd: number; priceKnown: boolean
}

const timeZone = (): string | undefined => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone } catch { return undefined }
}

export const localAPI = {
  options: (): Promise<LocalOptions> => api.get('/local-businesses/options', noServerToast).then(res => res.data),
  create: (input: LocalInput): Promise<Table & { sheetId: string; local: LocalView }> =>
    api.post('/local-businesses', input, { ...noServerToast, timeout: 60_000 }).then(res => res.data),
  estimate: (id: string): Promise<FindBusinessesEstimate> =>
    api.post(`/local-businesses/${id}/find-businesses`, { estimateOnly: true }, noServerToast)
      .then(res => res.data.estimate),
  find: (id: string, maxCostUsd: number): Promise<{ day: string; run_id: string }> =>
    api.post(`/local-businesses/${id}/find-businesses`, { maxCostUsd, timeZone: timeZone() }, noServerToast)
      .then(res => res.data),
}
