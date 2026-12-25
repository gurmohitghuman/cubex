// Over 200 lines: the one registry of numbers the code shares; big areas keep theirs in the files below.
// AI / OpenRouter constants live in constants-ai.ts (200-line guardrail split);
// re-exported here so every call site keeps importing from './constants'.
export * from './constants-ai';
// Enrichment (treg.to) constants, same split.
export * from './constants-enrich';
export * from './constants-enrich-async';
// Clean data and formula columns, same split.
export * from './constants-clean';
export * from './constants-formula';
// Lookup columns, same split.
export * from './constants-lookup';
// "Paste a cURL command" constants, same split.
export * from './constants-curl';
// HTTP column retries and the response code column; "run finished" webhooks.
export * from './constants-http-retry';
export * from './constants-run-hooks';
// Auto-delete on a webhook sheet.
export * from './constants-webhook-auto-delete';
// Usage history, same split.
export * from './constants-usage';
// Waterfall columns, same split.
export * from './constants-waterfall';
// Call deadlines, the failure brake and the stalled-run sweep, same split.
export * from './constants-run-safety';
// The trash and the sheet change log, same split.
export * from './constants-trash';
// AI visibility tables, same split.
export * from './constants-ai-visibility';
export * from './constants-hiring';
export * from './constants-local';
// Cost ceilings and the AI run spend limit, same split.
export * from './constants-spend';
// The HTTP server's timeouts, same split (a file of its own: lib/server-timeouts.ts reads nothing else).
export * from './constants-server';
// The WAL checkpoint worker's marks, same split.
export * from './constants-wal';
// The running version and the release check, same split.
export * from './constants-version';
// Undoing a run, same split.
export * from './constants-undo';
import { envInt, envMs } from './env-int';

// Centralized regexes used by multiple routes
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// RELAXED, Google-Sheets-like column-name rule used by EVERY column-creation path
// (manual add/rename, AI/HTTP new columns, webhook mapping, CSV import) via the
// shared helpers in lib/column-names.ts. Real-world names carry symbols
// ("# Revenue", "$ ARR", "Q1 (2024)") and tooling prefixes ("__source_lsn" from
// Postgres CDC); storage handles them fine (jsonPath double-quotes the JSON key;
// /column refs normalize via normalizeColumnName), so rejecting them is gratuitous
// friction. We allow any name EXCEPT: (a) no alphanumeric at all (symbol-only like
// "%", which normalizes to an empty /token), (b) the path-unsafe " and \ (stripped
// by sanitizeColumnName before this is tested), (c) control chars. Cap mirrors
// sanitizeColumnName (200). The one reserved internal name is handled separately.
export const RELAXED_COLUMN_NAME_PATTERN = /^(?=.*[A-Za-z0-9])[^"\\\x00-\x1F\x7F]{1,200}$/;
// Column names Cubex reserves because they collide with grid internals. ONLY
// __rowIndex is unsafe: row objects are built as { __rowIndex, ...row.data } and
// getRowId reads it, so a data column of that name breaks row identity.
// (__rowNumber/__addColumn are pseudo-COLUMN ids in a different namespace — data
// columns get opaque col_xxxx colIds — so they're safe as data NAMES.)
export const RESERVED_COLUMN_NAMES = new Set(['__rowIndex']);
export const API_KEY_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;
// Longest name a saved API key gets when it's saved or renamed (services/saved-keys.ts).
// A longer name saved before the cap keeps working everywhere: it is used, listed,
// paged and looked up by name as before.
export const API_KEY_NAME_MAX = 200;

// Password rules for the single account (lib/password.ts). The max stops a
// huge body from tying up an argon2 hash.
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 256;

// Failed login / setup / change-password attempts allowed per window, shared by
// the whole instance, and the same again for each browser that has signed in
// before (lib/limits.ts). Env-overridable for test harnesses.
export const LOGIN_RATE_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_RATE_MAX = envInt('LOGIN_RATE_MAX', 10);
// How long a browser stays one that has signed in before (lib/device-cookie.ts);
// each sign-in starts it again.
export const DEVICE_COOKIE_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;

// Cache TTLs
export const HTTP_REQUEST_CACHE_TTL_MS = 5 * 60 * 1000;

// Limits. Guards against one oversized import or runaway script, not quotas:
// there is no cap on tables or sheets. An upload streams to disk and is read
// back in slices (lib/csv-import-parse.ts), so this caps disk use and import
// time, not memory: 500 MB holds a million rows of about 30 columns.
export const MAX_CSV_UPLOAD_BYTES = envInt('MAX_CSV_UPLOAD_MB', 500) * 1024 * 1024;
export const MAX_TABLE_NAME_LENGTH = 100;
export const MAX_SHEET_NAME_LENGTH = 100; // match MAX_TABLE_NAME_LENGTH; Google Sheets allows ~100
export const MAX_TEMPLATE_NAME_LENGTH = 200;
export const MIN_API_KEY_VALUE_LENGTH = 10;
// Per-sheet caps. Counts every column type (manual, AI Output, AI Data,
// HTTP master, HTTP extracted) and every row regardless of how it got there.
// Enforced at every column-creating + row-creating site, with getSheetColumns()
// and with rowRoom() or countRows() (lib/sql-helpers.ts). A million rows is
// comfortable: reads page from the index, and every whole-sheet job (import,
// sort, column rename or delete, runs) streams or works in slices, so memory
// stays flat and the server keeps answering. Raise it via env if you need more.
export const MAX_COLUMNS_PER_SHEET = envInt('MAX_COLUMNS_PER_SHEET', 200);
export const MAX_ROWS_PER_SHEET = envInt('MAX_ROWS_PER_SHEET', 1_000_000);
// Trying column changes on sample rows (services/sheet-test*.ts): a test starts with this many rows from the top
// (or the rows chosen), takes this many more at a time, and holds at most SHEET_TEST_MAX_ROWS.
export const SHEET_TEST_ROWS = 10;
export const SHEET_TEST_MAX_ROWS = 50;

// lib/column-repair.ts reads a sheet's rows in slices of this many between
// requests (about 25 ms each), so its full-sheet key scan never blocks one.
export const COLUMN_REPAIR_SLICE_ROWS = 20_000;
// Rows written per transaction by heavy jobs (import, sort, column rename and
// delete, run placeholders): each slice stays well under 100 ms, so the server
// answers other requests between slices (lib/slices.ts).
export const HEAVY_SLICE_ROWS = 5_000;
// Within that, a slice that rewrites, moves or deletes whole rows ends at this many bytes of them (lib/slice-bytes.ts,
// octet_length read from each row's header): SQLite writes a changed row's whole record again, every page of its
// cells, and zeroes what it frees (secure_delete). 5,000 rows holding a 16 KB answer each wrote about 20,000 frames
// (80 MB of WAL, past journal_size_limit) in one commit and held the server 160 to 244 ms. A move writes each row
// twice (into the trash and out of the rows), so it counts half. Rows under about 1.6 KB still go 5,000 a slice.
export const HEAVY_SLICE_BYTES = 8_000_000;
// The row walk (lib/row-order.ts) sums a slice's rowid span for that only while the span holds at most this many
// rowids for each of the slice's rows: the sum reads every row in it, other sheets' too. A sheet whose rows sit before
// and after another's (or a run's scattered targets) reads its own rows' sizes instead: summed, a walk over a
// 2,000-row sheet around a 1,000,000-row one held the server 160 ms in one slice.
export const SLICE_SPAN_ROWIDS_PER_ROW = 2;
// A slice of a CSV import, a clean, formula or lookup column's fill or follow, or a column added from an answer also
// stops once it has taken this long (one row at least; lib/slice-clock.ts), and a run start's seed takes as many rows
// as fit it while such columns read the run's (lib/placeholder-cells.ts). Sized by rows alone, a slice of 5,000
// took a median 90 to 96 ms on Windows CI (63 to 72 on Linux), so a slow moment on the runner could pass 200 ms.
export const BULK_SLICE_MS = 40;
// Stored AI/HTTP results written per slice (a sheet's results deleted, a sort moving them with their rows). An
// answer keeps up to ENRICH_STORED_RAW_MAX_BYTES (16 KB) raw, and deleting or moving one writes every page it spans
// (lib/db.ts zeroes freed pages: secure_delete). 5,000 such results in one slice wrote 81 to 82 MB of WAL, past
// journal_size_limit (64 MB), and held the server 235 to 343 ms; 500 wrote about 8.5 MB in under 30 ms.
export const RESULTS_SLICE_ROWS = 500;
// A cancelled or failed run's clear puts each ⏳ cell back to what its undo
// journal kept (lib/run-undo/clear-back.ts): one journal lookup per cell, about
// as costly as the rest of that row's clear. With K columns put back a slice
// holds at most this many / (1 + K) rows (3,500 at 1, 2,333 at 2). When columns
// read them, a second lookup per cell (did it read as empty before?) makes that
// / (1 + 2K); the rows told them go as one span a slice (lib/derived-spans.ts).
// Measured at 200,000 rows on random ids, none reading them: slices of 5,000
// rows went from a median 20 ms to 30 ms with one column put back (up to 201
// ms with SQLite's own checkpoint inside). Sized so: a median 21 ms, the
// longest 53 to 90 ms, as the clear that empties cells (56 to 104 ms); the
// whole clear 1.4 to 1.6 s (1.0 to 1.2 s). Two columns: the longest 56 to 67
// ms, once 296 ms (58 to 94 ms), 2.1 to 2.5 s (1.2 to 1.3 s). The longest are
// commits SQLite checkpoints in. With 3 or 20 formulas reading the column (rows
// in storage order, one run each) the clear took 3.5 and 3.8 s (21 and 134 s
// when it queued each told row for each formula), its slices up to 50 and 55 ms.
export const PLACEHOLDER_CLEAR_BACK_ROWS = 7_000;
// A journaled heavy job (a sort, a CSV import's clean-up) that fails half-way
// keeps its sheet busy and is retried in the background, waiting this long
// before the first retry and doubling up to the cap (lib/sheet-busy.ts).
export const HEAVY_JOB_RETRY_MS = envMs('HEAVY_JOB_RETRY_MS', 2_000);
export const HEAVY_JOB_RETRY_MAX_MS = 60_000;
// Copying a sheet's values (services/sheet-copy-job.ts): a slice also ends at
// this much row data read, and a slice failing this many times in a row ends the copy.
export const SHEET_COPY_SLICE_CHARS = 8_000_000;
export const SHEET_COPY_ATTEMPTS = 5;
// A copy's slice also stops adding rows once it has taken this long (one row at least). 5,000 rows of about 230
// characters took about 100 ms a slice on Windows CI (60 to 80 on Linux), so a slow moment on the runner held the
// server 286 ms. A slower machine or a busy CPU now makes a slice smaller instead of longer.
export const SHEET_COPY_SLICE_MS = 40;
// A run's leftover ⏳ clear (lib/run-placeholders.ts) that failed leaves the run
// marked 'clearing', which holds off sorts and renames. Every interval, clears
// marked longer ago than the stale age are run again (a million-row clear
// takes well under a minute).
export const RUN_CLEANUP_SWEEP_MS = 60_000;
export const RUN_CLEANUP_STALE_MINUTES = 5;

// HTTP API defaults
export const HTTP_REQUEST_TIMEOUT_MS = 30000;
// Bounds for a run's own request timeout (requestConfig.timeout).
export const HTTP_MIN_TIMEOUT_MS = 1_000;
export const HTTP_MAX_TIMEOUT_MS = 120_000;
// What a request says it is when its template sets no User-Agent (lib/http-default-headers.ts). No version in it:
// the request can go to any address, one a webhook or an AI answer wrote among them.
export const HTTP_DEFAULT_USER_AGENT = 'Cubex (+https://github.com/gurmohitghuman/cubex)';
export const HTTP_DEFAULT_BATCH_SIZE = 5;
// Max in-run request fan-out for ONE HTTP or enrichment run (the batch size
// clamp in http-runner and enrich-runner), the same as AI's. The user decides
// how high to go: HTTP columns default to HTTP_DEFAULT_BATCH_SIZE because many
// third-party APIs rate-limit low. Env-overridable.
export const HTTP_MAX_CONCURRENCY = envInt('HTTP_MAX_CONCURRENCY', 100);
// "Run first rows" on an AI or HTTP API column (a test before a big run) takes
// at most this many of the sheet's top rows.
export const MAX_FIRST_ROWS = 1000;
// GET /api/http/runs: active runs plus each column's newest, at most this many.
export const HTTP_RUNS_LIST_MAX = 500;
// Requests an HTTP column preview makes at once (it previews up to 20 rows, so
// one at a time could run past its 60 s deadline).
export const HTTP_PREVIEW_CONCURRENCY = 5;

// Sidequest worker pool size (queue.ts): how many AI/HTTP runs execute at once.
// Runs started beyond this wait as 'pending' until a worker frees up.
export const WORKER_POOL_SIZE = envInt('SIDEQUEST_MAX_CONCURRENT_JOBS', 4);
// Its job threads: none kept while nothing runs (Sidequest's default kept one per
// CPU core alive); one with no job for this long exits, so back-to-back runs
// (auto-run starts a batch every AUTORUN_SWEEP_MS) reuse it.
export const SIDEQUEST_IDLE_THREAD_MS = 60_000;
// How often the Sidequest worker looks for a job to start while it has none or
// is full (its default, 100 ms, kept it busy all day). A new run starts within
// about this long; one waiting for a free slot, within about twice it.
export const SIDEQUEST_POLL_MS = envMs('SIDEQUEST_POLL_MS', 1000);

// Incoming webhooks (POST /api/webhooks/:token). The app's only unauthenticated
// write surface — every number here is a guard. See docs/webhooks.md.
//
// Body cap: 512 KB per POST, vs the 32 MB global express.json limit. The webhook
// router declares its OWN express.json({ limit }) so this small cap governs the
// public path. Oversize -> 413.
export const WEBHOOK_MAX_BODY_BYTES = 512 * 1024;
// The body must arrive this long after the headers (a deadline: a trickle doesn't extend it), else 408. 512 KB
// in 30 s needs only ~17 KB/s. Tighter than every request's own deadline (lib/request-deadline.ts).
export const WEBHOOK_BODY_TIMEOUT_MS = envMs('WEBHOOK_BODY_TIMEOUT_MS', 30_000);
// Per-token ingestion rate limit (token-bucket keyed on the webhook source),
// ~10 records/sec, burst 20, so a misbehaving sender can't flood a sheet.
// Excess -> 429.
export const WEBHOOK_RATE_PER_SEC = 10;
export const WEBHOOK_RATE_BURST = 20;
// Idle entries in the per-token bucket Map are evicted after this long so
// deleted/rotated webhooks don't linger in memory.
export const WEBHOOK_BUCKET_IDLE_EVICT_MS = 5 * 60 * 1000;
// Events one webhook may have arriving at once (their bodies still coming in). The bucket counts starts, so
// slow bodies could otherwise pile up within it (each may take WEBHOOK_BODY_TIMEOUT_MS). Excess -> 429.
export const WEBHOOK_MAX_OPEN_BODIES = 20;
// Structural guard on the parsed payload (runs AFTER JSON.parse, BEFORE any
// extraction/write). Bounds json_set cost and delivery-store size. Over -> 400.
export const WEBHOOK_MAX_JSON_DEPTH = 10;
export const WEBHOOK_MAX_JSON_NODES = 5000;
// Per-cell size caps, two tiers (8KB "basic" cells, 200KB
// "action/enrichment" cells). BASIC = hand-entered / typed / CSV / API-written /
// webhook cells; ENRICHMENT = machine-generated AI output + HTTP-extracted
// values, which legitimately run long. Enforced at every cell-write site
// (clampCellChars in csv-safety.ts); mirrored in client/src/lib/constants.ts.
export const CELL_MAX_BASIC = 8000;
export const CELL_MAX_ENRICHMENT = 200000;
// A single extracted webhook value is truncated to this many chars before it's
// written into a cell. Webhook cells are the "basic" tier (a mapped field
// shouldn't write a huge cell), so this is CELL_MAX_BASIC.
export const WEBHOOK_MAX_CELL_CHARS = CELL_MAX_BASIC;
// Hard cap on the TOTAL serialized size of one appended row's cells, enforced
// before the INSERT. Bounds the worst case where many wide mappings each write
// up to WEBHOOK_MAX_CELL_CHARS — without this, 80 cols × 8 KB ≈ 625 KB/row would
// let one sender bloat the SQLite file to multi-GB before the row cap.
// Over -> the append still creates the row but extra cells are dropped (the row
// is never silently lost). 64 KB is generous for honest enrichment payloads.
export const WEBHOOK_MAX_ROW_DATA_BYTES = 64 * 1024;
// Max length of a stored mapping JSONPath. The client builder emits short paths;
// this bounds a hand-crafted API call and the per-delivery extraction cost.
export const WEBHOOK_MAX_JSONPATH_LEN = 500;
// The most values one path may look at before it stops with an error (lib/jsonpath-first.ts), a few seconds' work.
// The most numbers an 8 MB answer holds (4 million) take 20 million with one `..*` in the path, 32 million with more.
// A path with a quoted "^" gets a tenth.
export const JSONPATH_MAX_VISITS = 100_000_000;
// Raw-payload retention per webhook source: keep the newest deliveries up to BOTH
// bounds (count AND bytes), whichever is smaller. The appended ROW always stays;
// pruning only drops the stored raw JSON in webhook_deliveries.
export const WEBHOOK_RAW_KEEP_COUNT = 1000;
export const WEBHOOK_RAW_KEEP_BYTES = 10 * 1024 * 1024; // ~10 MB
// Hard lifetime cap on the NUMBER of webhook_deliveries rows kept per source.
// Payload pruning above only clears the raw JSON but keeps the (tiny) metadata
// row forever — so a "fill a sheet, delete the rows, repeat" cycle would grow the
// table unboundedly. This deletes the oldest delivery ROWS beyond the cap. Set
// well above WEBHOOK_RAW_KEEP_COUNT so the "raw no longer retained" UI state
// still works for the recent window; a metadata row is ~a few hundred bytes, so
// 5000 rows ≈ a couple MB/source worst case.
export const WEBHOOK_DELIVERY_KEEP_COUNT = 5000;
// Deliveries kept for a sheet while it is tested on a copy (lib/webhook-hold.ts), added when the test ends: at most
// this many, or this many bytes of payloads; past either, a delivery is refused (409) so the sender tries it again.
export const WEBHOOK_HELD_MAX_COUNT = 10_000;
export const WEBHOOK_HELD_MAX_BYTES = 100 * 1024 * 1024;
// :token URL-segment format (base64url of 32 random bytes -> 43 chars). A cheap
// regex pre-check rejects malformed tokens with a generic 404 before any DB work.
export const WEBHOOK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
// A delivery's Idempotency-Key (lib/webhook-idempotency.ts): kept a day, at most this long.
export const WEBHOOK_IDEMPOTENCY_MS = 24 * 60 * 60 * 1000;
export const WEBHOOK_IDEMPOTENCY_KEY_MAX = 255;
// Expired keys are deleted this many at a time, at most this many times a sweep.
export const WEBHOOK_IDEMPOTENCY_PRUNE_ROWS = 1000;
export const WEBHOOK_IDEMPOTENCY_PRUNE_SLICES = 20;

// ---- Personal access tokens (/api/v1, /mcp) — docs/mcp.md ----
// Full token: cubex_pat_ + 64 hex chars (32 random bytes). Cheap-format regex
// rejects malformed Bearer values with a generic 401 before any hashing/DB work
// (same posture as WEBHOOK_TOKEN_PATTERN).
export const ACCESS_TOKEN_PREFIX = 'cubex_pat_';
export const ACCESS_TOKEN_RAW_BYTES = 32;
export const ACCESS_TOKEN_PATTERN = /^cubex_pat_[0-9a-f]{64}$/;
// How much of the full token is kept as the display prefix ("cubex_pat_ab3"):
// the fixed prefix plus three random characters.
export const ACCESS_TOKEN_DISPLAY_PREFIX_CHARS = ACCESS_TOKEN_PREFIX.length + 3;
// Names: same charset as API_KEY_NAME_PATTERN plus spaces, bounded length.
export const ACCESS_TOKEN_NAME_PATTERN = /^[a-zA-Z0-9 _-]{1,60}$/;
export const MAX_ACCESS_TOKENS_PER_USER = 10;
// 'write' and 'run' imply 'read'; 'secrets' requires 'run' (never alone).
export const ACCESS_TOKEN_SCOPES = ['read', 'write', 'run', 'secrets'] as const;
export const MAX_ACCESS_TOKEN_EXPIRY_DAYS = 365;
// last_used_at is throttled through an in-memory guard so token auth never
// puts a DB write on every request's hot path (the single writer belongs to
// UI autosave).
export const ACCESS_TOKEN_LAST_USED_WRITE_INTERVAL_MS = 60 * 1000;
// A last-used write refused because another connection held the write lock is tried again this much later
// (lib/token-last-used.ts), until it is written.
export const ACCESS_TOKEN_LAST_USED_RETRY_MS = 1_000;
// A table's last open (lib/table-opened.ts) refused the write lock is tried again this much later, until written.
export const TABLE_OPENED_RETRY_MS = 1_000;
// A token's spend cap (services/token-spend.ts): set in Settings, at most this many dollars.
export const MAX_TOKEN_SPEND_CAP_USD = 1_000_000;
// /api/v1 body/rate/paging/batch caps live in api-v1-constants.ts.


// Boot reads the whole database file to check it (lib/db.ts); above this size
// the log says so first, so a slow boot doesn't look like a hang.
export const DB_CHECK_NOTICE_BYTES = 500 * 1024 * 1024;
// Set to the database path by the process that checked it, so the processes and
// threads it starts (which inherit its environment) don't read the file again.
export const DB_CHECKED_ENV = 'CUBEX_DB_CHECKED';
// The served app's build id (lib/build-id.ts) looks at index.html on disk at most this often.
export const BUILD_ID_RECHECK_MS = 5000;

// The sample table (services/sample-table.ts) fills its free columns one after
// another: each waits up to this long for the one before to finish filling
// (25 rows take a few milliseconds), checking this often. Two waits stay under
// the app's SAMPLE_CREATE_TIMEOUT_MS.
export const SAMPLE_STEP_WAIT_MS = 20_000;
export const SAMPLE_STEP_POLL_MS = 20;

// Social research tables (lib/social/, services/social-*.ts). Guards, not quotas.
export const SOCIAL_MAX_SEARCHES = 10;
export const SOCIAL_MAX_SEARCH_CHARS = 100;
// Posts kept per search per platform (a search answers its first page: about 20 to 30).
export const SOCIAL_POSTS_PER_SEARCH = 30;
export const SOCIAL_MAX_POSTS_PER_SEARCH = 50;
export const SOCIAL_MAX_DAYS = 365;
// Find posts starts each platform's search on one Searches sheet: each start holds it while it sets up its rows
// (a few rows: milliseconds), so the next waits for it, at most this long.
export const SOCIAL_START_WAIT_MS = envMs('SOCIAL_START_WAIT_MS', 15_000);
// How many of a run column's input lists (lib/run-inputs/sets.ts) the out-of-date check reads, newest first. A row
// made from an older list never reads out of date, as a row no run stamped (docs/mcp.md says 16).
export const RUN_INPUT_SETS_READ = 16;
// "Creator's usual views" (lib/social/usual.ts): the creator's recent posts asked for (one call's page), the fewest
// with views it takes to say what their usual is, and how many times their usual makes a post stand out.
export const SOCIAL_RECENT_POSTS = 30;
export const SOCIAL_USUAL_MIN_POSTS = 3;
export const SOCIAL_STANDS_OUT_TIMES = 3;
