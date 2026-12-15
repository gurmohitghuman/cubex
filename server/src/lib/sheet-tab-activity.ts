// What a sheet's tab shows next to its name (client components/sheet/SheetTabActivityDot.tsx): a green blinking dot
// while a run is going on the sheet or a list enrichment is adding rows to it, and a gray one while its runs are
// only paused. The sheet list (lib/sheet-crud-helpers.ts) gives each sheet these three values, and the tab list key
// (lib/sheet-list-key.ts) moves with them, so an open table's tabs follow runs as they start, pause and end.

// adding_rows: a list enrichment is adding rows to the sheet (its run into it is going, or its results are being
// added).
export const ADDING_ROWS_SQL = `(EXISTS (SELECT 1 FROM http_runs r WHERE r.dest_sheet_id = sheets.id
    AND r.status IN ('pending', 'running'))
  OR EXISTS (SELECT 1 FROM enrichment_list_items li WHERE li.dest_sheet_id = sheets.id
    AND li.status = 'pending' AND li.wait_reason IS NULL AND li.user_id = sheets.user_id))`;

// runs_going and runs_paused: the sheet's AI and HTTP runs (enrichments and waterfalls are HTTP runs) going now
// (pending or running) and paused, counted as the home counts them (services/table-runs.ts): never a setup-only
// run. Each count repeats its run table's partial-index WHERE word for word (migrations 014 and 059), so it reads
// only the few runs going now, and `+user_id` keeps the planner off the user_id index, which holds every run the
// account ever had.
const runCount = (runs: 'ai_runs' | 'http_runs', paused: boolean): string =>
  `(SELECT COUNT(*) FROM ${runs} WHERE sheet_id = sheets.id AND +${runs}.user_id = sheets.user_id
    AND status IN ('pending', 'running', 'paused') AND ${runs}.status ${paused ? '=' : '<>'} 'paused'
    AND ${runs}.setup_only = 0)`;
export const RUNS_GOING_SQL = `(${runCount('ai_runs', false)} + ${runCount('http_runs', false)})`;
export const RUNS_PAUSED_SQL = `(${runCount('ai_runs', true)} + ${runCount('http_runs', true)})`;

// The three, as the columns of a SELECT FROM sheets.
export const TAB_ACTIVITY_COLUMNS =
  `${ADDING_ROWS_SQL} AS adding_rows, ${RUNS_GOING_SQL} AS runs_going, ${RUNS_PAUSED_SQL} AS runs_paused`;
