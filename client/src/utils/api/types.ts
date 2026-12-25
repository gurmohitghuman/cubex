// Over 200 lines: the shared API types, one list kept in step with the server's shapes.
import type { ColumnSpend, SheetAutorun } from './types-autorun'
import type { CleanColumnView } from './clean'
import type { FormulaColumnView } from './formula'
import type { SheetView } from './views'
import type { LookupColumnView } from './lookup'
import type { AutoDedupeView } from './dedupe'
import type { AiVisibilityView } from './ai-visibility'
import type { HiringView } from './hiring'
import type { SocialView } from './social'
import type { LocalView } from './local'
import type { SheetTestView } from './sheet-test'

// A table's runs going now and paused, and the first sheet with one (the home's Runs column links to it).
export interface TableRuns { id: string; running: number; paused: number; sheet_id: string }

export interface Table {
  id: string
  name: string
  created_at: string
  updated_at: string
  row_count: number
  // GET /tables: the table's rows changed since they were last counted, so row_count is that count and a new one is
  // being made (the home waits for it, useTableRowCounts).
  row_count_updating?: boolean
  // GET /tables: its runs going now (running counts pending ones) and paused; left out when it has none.
  runs?: TableRuns
  // The home's Favorites (the star) and Recent (when the user last opened it here; null until then).
  starred?: boolean
  last_opened_at?: string | null
  sheets?: Sheet[]
  // Tab-list fingerprint from GET /tables/:id; seeds the change-poll's tab check.
  sheets_key?: string | null
  // GET /tables/:id: copies of its sheets where column changes are being tried (utils/api/sheet-test.ts). Opened by
  // id, never shown as tabs: the tab of the sheet each tests stays highlighted.
  test_sheets?: Sheet[]
}

export interface Sheet {
  id: string
  table_id: string
  name: string
  // What the sheet is for, in its owner's words (the tab's hover note, its menu's Description).
  description?: string | null
  position: number
  created_at: string
  updated_at: string
  sort_state?: string | null
  empty_filter?: string | null
  column_filters?: string | null
  // The active view's filters the two above can't hold (a `where` list, JSON),
  // and which saved view is active (server services/view-store.ts).
  row_filter?: string | null
  active_view_id?: string | null
  default_ai_model?: string | null
  default_ai_concurrency?: number | null
  // Optimistic-concurrency token for row_index meaning (server migration 021).
  // Echoed back on cell-edit / bulk-delete writes; a mismatch ⇒ 409 (the sheet
  // was sorted / replace-imported elsewhere) and the client reloads.
  row_generation?: number
  // Live-update signal (webhook appends + /api/v1 mutations bump it). Seeds the
  // change poll so a write landing between the sheet GET and the first poll
  // still triggers a reload.
  data_version?: number
  // What the sheet's tab dot shows (lib/sheet-tab-activity.ts): a list enrichment is adding rows to this sheet,
  // and its runs going now and paused.
  adding_rows?: number
  runs_going?: number
  runs_paused?: number
  // A test's copy: the sheet it tests (utils/api/sheet-test.ts).
  test_of?: string | null
}

// Authoritative per-column type, server-derived from run records (NOT guessed
// from cell contents). Columns absent from columnTypes are plain. Keep the union
// in sync with server lib/column-types.ts.
export type ColumnType =
  | 'ai-output' | 'ai-data' | 'http-master' | 'http-extracted' | 'enrich-status' | 'waterfall' | 'waterfall-step'
  | 'webhook-source' | 'webhook-mapped' | 'clean' | 'formula' | 'lookup'

export interface SheetData {
  sheet: Sheet
  data: {
    rows: Array<{ rowIndex: number; data: Record<string, string> }>
    columns: string[]
    totalRows: number
    // Client-side, never sent by the server: the place in the view (0 = its
    // first row) of rows[0]. The tab holds a window of rows; search can move it
    // deep into a big sheet (hooks/sheet/reloadWindow.ts). Absent = 0.
    windowStart?: number
    columnTypes?: Record<string, ColumnType>
    // Auto-run per column, and what each enrichment column spent (header ⚡ and tooltip).
    autorun?: SheetAutorun
    columnSpend?: Record<string, ColumnSpend>
    // Clean data columns' setups, by column (the header icon, the column menu, Edit cleaning).
    cleanColumns?: Record<string, CleanColumnView>
    // Formula columns' setups, by column (the header icon, the column menu, Edit formula).
    formulaColumns?: Record<string, FormulaColumnView>
    // Saved views, Default first (the view menu; the active one's hidden columns).
    views?: SheetView[]
    // Lookup columns' setups, by column (the header icon, the column menu, Edit lookup).
    lookupColumns?: Record<string, LookupColumnView>
    // Column descriptions, by column (the header's note, the column menu's Description).
    columnDescriptions?: Record<string, string>
    // Auto-dedupe's setting (null: off): the toolbar shows it, the dialog edits it.
    autoDedupe?: AutoDedupeView | null
    // Each column a run fills (AI, HTTP API, enrichment, waterfall) → its run's main column.
    runColumns?: Record<string, string>
    // The sample sheet (Try with sample data): it shows its guide above the grid.
    sample?: boolean
    // An AI visibility table's questions sheet: it shows its guide above the grid.
    aiVisibility?: AiVisibilityView | null
    // A hiring table's sheets: they show its banner, with Check again, above the grid.
    hiring?: HiringView | null
    // A social research table's sheets: they show its guide, with Find posts, above the grid.
    social?: SocialView | null
    // A local business table's sheets: they show its banner, with Find businesses and Research, above the grid.
    local?: LocalView | null
    // A test of its column changes: the sheet shows read-only, its copy the test's banner.
    test?: SheetTestView | null
  }
}

// What a run's rows wait for (GET /ai/runs and /http/runs, server services/run-waiting-status.ts): the column,
// on another sheet when sheet_id is there (a waterfall's lookup step), the run that holds it, how many rows wait.
export interface RunWaiting {
  column: string
  sheet_id?: string
  sheet_name?: string
  table_id?: string
  held_by: { run_type: 'ai' | 'http' | 'enrichment' | 'waterfall'; run_id: string; column_name: string | null;
    status: string }
  rows_waiting: number
  parked: boolean
  since: string
  message: string
}

export interface AIRun {
  id: string
  sheet_id: string
  column_name: string
  prompt: string
  system_prompt?: string
  model: string
  temperature: number
  use_openrouter_web_search?: boolean
  use_web_fetch?: boolean
  max_chars?: number
  concurrency: number
  // Structured runs (several typed columns from one call per row): the typed
  // columns' spec (JSON), the "(Status)" column and the "(Data)" column.
  output_columns?: string | null
  status_column?: string | null
  data_column?: string | null
  // Web search engine sent, engine that ran the searches, mode and per-row cap.
  web_search_engine?: string | null
  web_search_engine_used?: string | null
  web_search_mode?: string | null
  web_search_max_per_row?: number | null
  // "Only run if" rule (null: every row) and the rows it kept out.
  run_if?: string | null
  condition_skipped_rows?: number | null
  status: 'pending' | 'running' | 'paused' | 'completed' | 'cancelled' | 'failed'
  // Why it paused itself ('spend_limit': at its own spend limit, which Resume raises), and that limit.
  pause_reason?: string | null
  // A run that paused itself: why, and what to change before resuming (server services/run-pause-words.ts).
  pause_message?: string
  // A running or pending run whose rows wait for a column another run holds (services/run-waiting-status.ts).
  waiting?: RunWaiting
  spend_limit_usd?: number | null
  total_rows: number
  processed_rows: number
  created_at: string
  updated_at: string
}

export interface AIResult {
  id: string
  run_id: string
  row_index: number
  // The row's cells as they were, only in older results: they aren't kept any more.
  input_values: string | null
  output_value: string
  status: 'pending' | 'completed' | 'failed' | 'accepted' | 'rejected'
  error_message?: string
  scraped_data?: string
  // What the row cost (OpenRouter's usage.cost), the searches that ran, and
  // every search call as JSON [{query, ran}]; null when not recorded.
  cost_usd?: number | null
  web_searches?: number | null
  web_search_queries?: string | null
  created_at: string
  updated_at: string
}

// A persisted AI Column draft (GET /ai/drafts/:sheetId). Written server-side by
// /ai/preview; previewResults is null when no COMPLETE preview exists or the
// sheet's row order changed since (stale rowIndex values must not be shown).
export interface AIDraft {
  config: {
    columnName: string
    prompt: string
    systemPrompt: string | null
    model: string
    temperature: number
    useOpenRouterWebSearch: boolean
    useWebFetch: boolean
    maxChars: number | null
    concurrency: number
    searchEngine?: string | null
    searchMode?: string | null
    maxSearchesPerRow?: number | null
    runIf?: string | null
    // Web fetch limits; absent: none.
    maxContentTokens?: number | null
    maxPagesPerRow?: number | null
  }
  previewResults: Array<{
    rowIndex: number
    value: string
    error?: string
    promptTokens?: number
    completionTokens?: number
    costUsd?: number
    searchQueries?: Array<{ query: string; ran: boolean }>
    webSearches?: number
  }> | null
  runTargetRows: number | null
}

export interface AIPreview {
  rowIndex: number
  // Server-assigned display ordinal (position in the server's sample). Render by
  // this, not rowIndex — see the mirror in components/ai-modal/types.ts.
  previewIndex?: number
  value: string
  error?: string
  // Actual tokens OpenRouter reported for this preview row (for run cost estimates).
  promptTokens?: number
  completionTokens?: number
  // What OpenRouter charged for the row, web fees included, and its searches.
  costUsd?: number
  searchQueries?: Array<{ query: string; ran: boolean }>
  webSearches?: number
  // A preview with output columns: the answer's typed fields, one per column.
  fields?: Record<string, string>
}

export interface HTTPRun {
  id: string
  sheet_id: string
  config: string
  status: 'pending' | 'running' | 'paused' | 'completed' | 'cancelled' | 'failed'
  total_rows: number
  processed_rows: number
  master_column_name?: string
  // A run that paused itself (lib/run-pool.ts on the server): why, in error_message, and as pause_message
  // the words the sheet shows beside Resume (services/run-pause-words.ts).
  pause_reason?: string | null
  error_message?: string | null
  pause_message?: string
  // A running or pending run whose rows wait for a column another run holds (services/run-waiting-status.ts).
  waiting?: RunWaiting
  created_at: string
  updated_at: string
}

export interface HTTPResult {
  id: string
  run_id: string
  row_index: number
  request_config: string
  response_data: string | null
  extracted_fields: string
  status: 'pending' | 'completed' | 'failed'
  error_message?: string
  created_at: string
  updated_at: string
}

export interface HTTPPreview {
  rowIndex: number
  status: 'success' | 'error' | 'skipped'
  extractedFields: Record<string, any>
  requestSummary?: { method: string; url: string }
  error?: string
  reason?: string
}

export interface HTTPColumnAssociation {
  id: string
  sheet_id: string
  master_column_name: string
  extracted_column_name: string
  run_id: string
  created_at: string
}

export * from './types-settings'
export * from './types-enrich'
export * from './types-enrich-run'
export * from './types-autorun'
export * from './types-enrich-answer'
export * from './types-enrich-list'
