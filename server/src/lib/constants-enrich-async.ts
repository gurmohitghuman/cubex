import { envInt, envMs } from './env-int';

// treg tools that answer later (async): a run starts a job per row, asks its status now and then, and adds its
// results once it ends (services/enrich-async-*.ts, docs/enrichments.md "Tools that answer later").

// The first status check after a start, and the range a tool's own interval is held in.
export const ENRICH_ASYNC_FIRST_CHECK_MS = envMs('ENRICH_ASYNC_FIRST_CHECK_MS', 15_000);
export const ENRICH_ASYNC_MIN_CHECK_MS = envMs('ENRICH_ASYNC_MIN_CHECK_MS', 15_000);
export const ENRICH_ASYNC_MAX_CHECK_MS = envMs('ENRICH_ASYNC_MAX_CHECK_MS', 10 * 60_000);
// The longest a job may run when the catalog names none (treg gives up on a job after a day).
export const ENRICH_ASYNC_DEFAULT_MAX_AGE_S = 24 * 3600;
export const ENRICH_ASYNC_MAX_AGE_CAP_S = 24 * 3600;
// Status checks in a row with no readable answer before the row fails (its job record is kept: a rerun asks again,
// and the settle sweep still settles its charge). Results asks that fail get as many tries.
export const ENRICH_ASYNC_MAX_POLL_ERRORS = 5;
// The settle sweep (services/enrich-async-sweep.ts): how often it looks, how many job records it asks treg about
// per look (GET /calls/<id>, free), how old a job is before its first ask, and the wait between asks (doubling
// from the first to the last). A job whose charge treg still hasn't settled after the last age keeps its hold as
// the cost, the safe side.
export const ENRICH_ASYNC_SWEEP_MS = envMs('ENRICH_ASYNC_SWEEP_MS', 60_000);
export const ENRICH_ASYNC_SWEEP_BATCH = 20;
export const ENRICH_ASYNC_SWEEP_AGE_MS = envMs('ENRICH_ASYNC_SWEEP_AGE_MS', 15 * 60_000);
export const ENRICH_ASYNC_SWEEP_FIRST_WAIT_MS = envMs('ENRICH_ASYNC_SWEEP_FIRST_WAIT_MS', 15 * 60_000);
export const ENRICH_ASYNC_SWEEP_MAX_WAIT_MS = 6 * 3600_000;
// A job whose results were written before treg settled its charge: the sweep's next ask, its waits starting over.
export const ENRICH_ASYNC_SETTLE_SOON_MS = envMs('ENRICH_ASYNC_SETTLE_SOON_MS', 2 * 60_000);
export const ENRICH_ASYNC_SETTLE_GIVE_UP_MS = 30 * 24 * 3600_000;
// Settled job records of jobs delivered or failed, and staged parts a stopped run left, are pruned after this many
// days, in slices of TRASH_SLICE_ROWS (settled records of jobs never added once the longest time limit has passed
// too). Settled records whose row is gone (and whose sheet has no rows in the trash) go sooner: each look checks
// this many records' rows, moving on through the table.
export const ENRICH_ASYNC_KEEP_DAYS = 30;
export const ENRICH_ASYNC_GONE_SCAN = 1000;
// A results file from the provider's file host (not treg): the most bytes read, the whole download's deadline, and
// the most rows taken from it. One CSV row's most bytes guards the parser against a file with no line breaks.
export const ENRICH_ASYNC_FILE_MAX_BYTES = envInt('ENRICH_ASYNC_FILE_MAX_BYTES', 200 * 1024 * 1024);
export const ENRICH_ASYNC_FILE_TIMEOUT_MS = envMs('ENRICH_ASYNC_FILE_TIMEOUT_MS', 10 * 60_000);
export const ENRICH_ASYNC_MAX_ROWS = 100_000;
export const ENRICH_ASYNC_MAX_ROW_BYTES = 64 * 1024;
// Results are journaled in parts of this many rows (each its own journal row, added by the drain in turn).
export const ENRICH_ASYNC_PART_ROWS = envInt('ENRICH_ASYNC_PART_ROWS', 5_000);
// Results kept in the row's stored answer, for the field picker (the rest go only to the journal).
export const ENRICH_ASYNC_SAMPLE_ROWS = 20;
