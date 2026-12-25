import { api } from './client'
import type { OutputColumnDraft } from '../../lib/output-columns'
import type { AIDraft, AIPreview, AIResult, AIRun, HTTPPreview, HTTPResult, HTTPRun } from './types'
import type { AiLimitView, RowSearchQuery, RunSpend, SearchPlanResponse } from './types-search'
import { previewStream } from './ai-preview-stream'
import { AI_HELPER_TIMEOUT_MS, RUN_RESULTS_SHOWN } from '../../lib/constants'

// Every consumer of these AI/HTTP helpers has its own catch block that surfaces a
// specific, actionable message (`error.response?.data?.error || …`). Opt these
// requests out of the interceptor's generic "Server error occurred" toast so a 5xx
// doesn't stack a useless second toast on top of the caller's message. Spread into
// each request config below. Background pollers (useActiveRuns) that only log are
// also better off without the generic toast.
const noServerToast = { skipServerErrorToast: true } as const

type AIRunParams = {
  sheetId: string
  columnName: string
  prompt: string
  systemPrompt?: string
  model?: string
  temperature?: number
  useOpenRouterWebSearch?: boolean // enable OpenRouter's web_search server tool
  useWebFetch?: boolean            // enable OpenRouter's web_fetch (scoped to /column-derived hosts)
  maxChars?: number
  previewSize?: number
  concurrency?: number
  // Web search engine, mode and per-row cap; sent only with web search on.
  searchEngine?: string
  searchMode?: string
  maxSearchesPerRow?: number
  // Web fetch limits; sent only with web fetch on.
  maxContentTokens?: number
  maxPagesPerRow?: number
  // "Only run if" rule (empty/absent: every row).
  runIf?: string
  // Save: the setup becomes the column's and nothing runs (the answer says saved).
  saveOnly?: boolean
  // Several typed columns from one answer per row (absent: one column).
  outputColumns?: OutputColumnDraft[]
}

export const aiAPI = {
  // Streaming preview (NDJSON over fetch) lives in ./ai-preview-stream — re-exported
  // here so callers keep the single aiAPI surface. The old non-streaming `preview`
  // helper was removed: /ai/preview now ONLY speaks NDJSON, so an axios JSON call
  // would mis-parse the stream. previewStream is the sole client entry point.
  previewStream,

  // reusedRows: how many previewed rows the server promoted into this run
  // instead of re-billing them (credit reuse — 0 when no valid draft matched).
  startRun: (params: AIRunParams): Promise<{ runId?: string; message: string; reusedRows?: number; saved?: boolean }> =>
    api.post('/ai/run', params, noServerToast).then(res => res.data),

  // Persisted modal draft (config + last complete preview). Written by the
  // server during /ai/preview; Back and run-start delete it.
  getDraft: (sheetId: string): Promise<AIDraft | null> =>
    api.get(`/ai/drafts/${sheetId}`, noServerToast).then(res => res.data.draft ?? null),

  deleteDraft: (sheetId: string): Promise<void> =>
    api.delete(`/ai/drafts/${sheetId}`, noServerToast).then(() => {}),

  // results: the last RUN_RESULTS_SHOWN only, in row order (the drawer's "Latest Results"), never the whole run's.
  // spend: what the run has cost and searched so far.
  getRun: (id: string): Promise<{ run: AIRun; results: AIResult[]; spend?: RunSpend }> =>
    api.get(`/ai/runs/${id}`, { params: { last: RUN_RESULTS_SHOWN }, ...noServerToast }).then(res => res.data),
  // A light read for the "Raise the spend limit" dialog: no results.
  spendLimit: (id: string): Promise<AiLimitView> =>
    api.get(`/ai/runs/${id}/spend-limit`, noServerToast).then(res => res.data),

  // The engine a model's searches would run on and its price, for the drawer's
  // web search options (server lib/web-search-plan.ts).
  searchPlan: (p: { model: string; engine: string; mode: string; cap: number | null }): Promise<SearchPlanResponse> =>
    api.get('/ai/search-plan', {
      ...noServerToast, params: { model: p.model, engine: p.engine, mode: p.mode || undefined, cap: p.cap ?? undefined },
    }).then(res => res.data),

  getRuns: (sheetId: string): Promise<AIRun[]> =>
    api.get(`/ai/runs`, { params: { sheetId }, ...noServerToast }).then(res => res.data),

  pauseRun: (id: string): Promise<void> => api.post(`/ai/runs/${id}/pause`, null, noServerToast).then(() => {}),
  // spendLimitUsd: a new spend limit, for a run that paused at its own (pause_reason spend_limit).
  resumeRun: (id: string, spendLimitUsd?: number): Promise<void> => api.post(`/ai/runs/${id}/resume`,
    spendLimitUsd === undefined ? null : { spendLimitUsd }, noServerToast).then(() => {}),
  cancelRun: (id: string): Promise<void> => api.post(`/ai/runs/${id}/cancel`, null, noServerToast).then(() => {}),

  // updateResult/commitResults were removed with the vestigial review step —
  // the run writes rows.data live, so there is nothing to accept or commit.
  // The server routes (/ai/results/:id, /ai/runs/:id/commit) remain as
  // defense-in-depth but have no client callers.

  // The sources behind one "(Data)" cell, looked up by the cell itself, with
  // what the row searched for and cost.
  getCellSources: (sheetId: string, rowIndex: number, column: string): Promise<{
    scrapedData: any[] | null
    search?: { searches: number; queries: RowSearchQuery[] } | null
    costUsd?: number | null
  }> =>
    api.get(`/ai/sheets/${sheetId}/sources`, { ...noServerToast, params: { row_index: rowIndex, column } }).then(res => res.data),

  // rowGeneration (optional): sent with a rowIndices selection so the server can
  // 409 if a sort/CSV-replace re-meant the indices since the user selected them.
  // opts.columnName: the exact header clicked, so the server reruns the run that
  // owns it instead of guessing from the base name. opts.mode: which rows
  // (the server's default is 'missing'); firstRows: only among the sheet's top rows.
  rerun: (
    sheetId: string, baseColumnName: string,
    opts: {
      rowIndices?: number[]; rowGeneration?: number; columnName?: string; firstRows?: number
      mode?: 'errored' | 'empty' | 'missing' | 'all'
    } = {},
  ): Promise<{ runId: string; message: string; targetRows: number }> =>
    api.post('/ai/rerun', { sheetId, baseColumnName, ...opts }, noServerToast).then(res => res.data),
}

export const httpAPI = {
  preview: (sheetId: string, config: any): Promise<{ previewResults: HTTPPreview[]; totalRows: number }> =>
    api.post('/http/preview', { sheetId, config }, { timeout: 120000, ...noServerToast }).then(res => res.data),

  // saveOnly: the setup becomes the column's (an existing HTTP API column takes one only so) and nothing runs.
  startRun: (
    sheetId: string, config: any, masterColumnName?: string, saveOnly?: boolean,
  ): Promise<{ runId: string; message: string }> =>
    api.post('/http/run', { sheetId, config, masterColumnName, ...(saveOnly ? { saveOnly: true } : {}) },
      noServerToast).then(res => res.data),

  // A plain HTTP API column's newest setup, as stored (the edit dialog's read).
  columnSetup: (sheetId: string, column: string): Promise<{ column: string; config: any }> =>
    api.get(`/http/sheets/${sheetId}/column-setup`, { params: { column }, ...noServerToast }).then(res => res.data),

  // Re-run an existing HTTP column (master column already created). mode='missing'
  // targets empty/❌/⏳ rows; rowIndices targets a selection; neither → all rows.
  rerun: (
    sheetId: string, masterColumnName: string,
    opts?: { mode?: 'missing'; rowIndices?: number[]; rowGeneration?: number; firstRows?: number },
  ): Promise<{ runId: string; message: string; targetRows: number }> =>
    api.post('/http/rerun', {
      sheetId, masterColumnName, mode: opts?.mode, rowIndices: opts?.rowIndices, rowGeneration: opts?.rowGeneration,
      firstRows: opts?.firstRows,
    }, noServerToast).then(res => res.data),

  controlRun: (jobId: string, action: 'pause' | 'resume' | 'cancel'): Promise<{ message: string }> =>
    api.post(`/http/jobs/${jobId}/control`, { action }, noServerToast).then(res => res.data),

  // Server returns the run flattened with a `results` array — we reshape to
  // {run, results} so callers can destructure cleanly. Without this the modal's
  // `const { run, results } = await httpAPI.getRun(...)` got both undefined.
  getRun: (jobId: string): Promise<{ run: HTTPRun; results: HTTPResult[] }> =>
    api.get(`/http/jobs/${jobId}`, noServerToast).then(res => {
      const { results, ...run } = res.data
      return { run: run as HTTPRun, results: (results || []) as HTTPResult[] }
    }),

  getRuns: (sheetId: string): Promise<HTTPRun[]> =>
    api.get('/http/runs', { params: { sheetId }, ...noServerToast }).then(res => res.data),

  // Template management
  getTemplates: (search?: string): Promise<any[]> =>
    api.get('/http/templates', { params: { search }, ...noServerToast }).then(res => res.data),

  getTemplate: (id: string): Promise<any> =>
    api.get(`/http/templates/${id}`, noServerToast).then(res => res.data),

  createTemplate: (template: { name: string; description?: string; config: any; tags?: string; is_draft?: boolean }): Promise<any> =>
    api.post('/http/templates', template, noServerToast).then(res => res.data),

  updateTemplate: (id: string, template: { name?: string; description?: string; config?: any; tags?: string; is_draft?: boolean }): Promise<any> =>
    api.put(`/http/templates/${id}`, template, noServerToast).then(res => res.data),

  deleteTemplate: (id: string): Promise<void> =>
    api.delete(`/http/templates/${id}`, noServerToast).then(() => {}),

  useTemplate: (id: string): Promise<void> =>
    api.post(`/http/templates/${id}/use`, null, noServerToast).then(() => {}),

  // AI Generate: server uses OpenRouter (optionally with web_fetch on docsUrl)
  // to return a filled HTTPAPIConfig the modal can drop into state and preview.
  // Slow: a docs-URL fetch + LLM round trip can take 20-30s, longer on a model that thinks first.
  generateConfig: (
    params: { goal: string; docsUrl?: string; keyedColumn?: string; sheetId: string },
  ): Promise<{ config: any; notes?: string; savedKeys?: { names: string[]; website: string | null } }> =>
    api.post('/http/generate-config', params, { timeout: AI_HELPER_TIMEOUT_MS, ...noServerToast })
      .then(res => res.data),

  // AI Troubleshoot: send the failed request shape + the upstream errors back
  // to the model and get a corrected config + a one-sentence explanation.
  // The server hides the keys in it from the model. earlier: the requests the form held before, so that it still knows
  // one a fix moved.
  troubleshootConfig: (
    params: { goal?: string; sheetId: string; currentConfig: any; errorSamples: any[]; earlier?: any[] },
  ): Promise<{ config: any; explanation: string }> =>
    api.post('/http/troubleshoot-config', params, { timeout: AI_HELPER_TIMEOUT_MS, ...noServerToast })
      .then(res => res.data),
}
