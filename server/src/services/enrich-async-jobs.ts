// The job records of tools that answer later (migration 078): one per job a row's run started, written with the
// start's ledger row (services/enrich-async-step.ts), so a job treg holds money for is never lost. Plain DB reads
// and writes, in worker threads too; every one scoped by user_id.
import { v4 as uuidv4 } from 'uuid';
import type { Statement } from 'better-sqlite3';
import { db } from '../lib/db';
import { ENRICH_ASYNC_SWEEP_AGE_MS, ENRICH_STORED_RAW_MAX_BYTES } from '../lib/constants';
import { withoutSignedLinks } from '../lib/enrich-async';

export type JobRecordState = 'running' | 'done' | 'failed' | 'delivered';
export type JobOutcome = 'success' | 'billed_failure' | 'failure' | 'expired' | 'gone' | 'routed';

export interface AsyncJob {
  id: string; user_id: string; sheet_id: string; row_id: string; run_id: string; start_run_id: string;
  access_token_id: string | null; status_column: string | null; tool_id: string; fingerprint: string;
  idempotency_key: string; start_call_id: string | null; job_id: string; reserved_micro: number; state: JobRecordState;
  outcome: JobOutcome | null; provider_status: string | null; settled_micro: number | null; checks: number;
  errors: number; answer_json: string | null; started_at: number; next_check_at: number; ended_at: number | null;
  error_message: string | null; settle_check_at: number; settle_checks: number;
}

// A job that ran past its time limit: treg has given it up by then and releases what it held.
export const EXPIRED = 'The provider never finished the job (it ran past its time limit). treg releases what it held.';

export interface NewJob {
  userId: string; sheetId: string; rowId: string; runId: string; statusColumn: string | null; toolId: string;
  fingerprint: string; key: string; callId: string | null; jobId: string; reservedMicro: number;
  startedAt: number; nextCheckAt: number; answer: unknown;
  // A waterfall's job Cubex can't follow: recorded ended, only for the settle sweep (lib/enrich-routed-pending.ts).
  routed?: true;
}

// A status answer as kept for the answer panel: signed links cut, nothing bigger than a stored answer's raw part.
// Never what a row's cells are made from (those come from the answer in hand: enrich-async-step.ts).
export function keptAnswer(answer: unknown): string | null {
  const text = JSON.stringify(withoutSignedLinks(answer) ?? null);
  return text.length <= ENRICH_STORED_RAW_MAX_BYTES ? text : null;
}

// A replay of the same start (same key, same job) finds its record there already. treg starting a second job
// under a key that has one (a replay window passed) gets a record of its own, never dropped. It keeps the access
// token the run counted the hold for (its usage record's, in the ledger's transaction), which the settled charge
// gives the difference back to. The settle sweep first asks about it once it is ENRICH_ASYNC_SWEEP_AGE_MS old
// (settle_check_at, never NULL: the sweep's reads, ended jobs first, go by it).
export function insertJob(j: NewJob): void {
  const other = db.prepare(`SELECT job_id FROM enrichment_async_jobs WHERE user_id = ? AND idempotency_key = ?
    AND job_id <> ? LIMIT 1`).pluck().get(j.userId, j.key, j.jobId) as string | undefined;
  if (other) console.warn(`treg started a second job for one request key (row ${j.rowId}): both are followed.`);
  db.prepare(`INSERT OR IGNORE INTO enrichment_async_jobs (id, user_id, sheet_id, row_id, run_id, start_run_id,
      access_token_id, status_column, tool_id, fingerprint, idempotency_key, start_call_id, job_id, reserved_micro,
      answer_json, started_at, next_check_at, state, outcome, ended_at, settle_check_at)
    VALUES (?, ?, ?, ?, ?, ?, (SELECT access_token_id FROM run_usage WHERE run_id = ? AND user_id = ?),
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(uuidv4(), j.userId, j.sheetId, j.rowId, j.runId, j.runId, j.runId, j.userId, j.statusColumn, j.toolId,
      j.fingerprint, j.key, j.callId, j.jobId, Math.max(0, j.reservedMicro), keptAnswer(j.answer), j.startedAt,
      j.nextCheckAt, j.routed ? 'failed' : 'running', j.routed ? 'routed' : null, j.routed ? j.startedAt : null,
      j.startedAt + ENRICH_ASYNC_SWEEP_AGE_MS);
}

// A waterfall's job that answers later (lib/enrich-routed-pending.ts): never followed, only settled by the sweep.
export function noteRoutedHold(
  j: Omit<NewJob, 'rowId' | 'callId' | 'jobId' | 'reservedMicro' | 'startedAt' | 'nextCheckAt' | 'answer'>
    & { rowId: string | null; callId: string | null },
  heldMicro: number,
): void {
  if (!j.callId || !j.rowId || heldMicro <= 0) return;
  const now = Date.now();
  insertJob({ ...j, rowId: j.rowId, callId: j.callId, jobId: j.callId, reservedMicro: heldMicro, startedAt: now,
    nextCheckAt: now, answer: null, routed: true });
}

export const jobForKey = (userId: string, key: string, jobId: string): AsyncJob | undefined => db.prepare(
  'SELECT * FROM enrichment_async_jobs WHERE user_id = ? AND idempotency_key = ? AND job_id = ?',
).get(userId, key, jobId) as AsyncJob | undefined;

export const loadJob = (userId: string, id: string): AsyncJob | undefined =>
  db.prepare('SELECT * FROM enrichment_async_jobs WHERE id = ? AND user_id = ?').get(id, userId) as
    AsyncJob | undefined;

// The number of this row's next job start with this tool (its key's attempt, j<n>), so it never matches a key an
// earlier job's start sent: past the highest the ledger ever recorded (never pruned) and past the job records (a
// start treg answered with no call id has no ledger row). Never lower than before, whatever the prune removed. A
// start that was sent but never answered (a crash) recorded nothing, so its resume sends the same key again.
export function nextJobNumber(userId: string, rowId: string, toolId: string): number {
  const attempts = db.prepare(`SELECT DISTINCT attempt FROM enrichment_calls
    WHERE row_id = ? AND tool_id = ? AND user_id = ? AND attempt GLOB 'j[0-9]*'`).pluck()
    .all(rowId, toolId, userId) as string[];
  const ledger = attempts.reduce((m, a) => Math.max(m, Number(/^j(\d+)/.exec(a)?.[1] ?? 0)), 0);
  const records = db.prepare(
    'SELECT COUNT(*) FROM enrichment_async_jobs WHERE row_id = ? AND tool_id = ? AND user_id = ?',
  ).pluck().get(rowId, toolId, userId) as number;
  return Math.max(ledger, records) + 1;
}

// The newest job of this row's same request still to deliver, whatever its age: a resumed run, a rerun or an
// auto-run picks it up instead of starting another (the run following it takes it over). One past its time limit
// is asked about first (enrich-async-follow.ts): it may well have finished, and only one treg gave up starts a new
// job. A job another live run follows (pending, running or paused: another column of the same tool and request)
// stays that run's, so two runs never pass a job back and forth. The write lock is taken only to take a job over: a
// job already this run's is read alone, as most visits are.
// Prepared once per thread (each has its own connection): every visit of a waiting row reads it, and preparing it
// each time cost four times the read.
let pickStmt: Statement | undefined;
export function adoptJob(
  userId: string, rowId: string, toolId: string, fingerprint: string, runId: string,
): AsyncJob | undefined {
  pickStmt ??= db.prepare(`SELECT * FROM enrichment_async_jobs j
      WHERE j.row_id = ? AND j.tool_id = ? AND j.fingerprint = ? AND j.user_id = ? AND j.state IN ('running', 'done')
        AND (j.run_id = ? OR NOT EXISTS (SELECT 1 FROM http_runs r WHERE r.id = j.run_id AND r.user_id = j.user_id
          AND r.status IN ('pending', 'running', 'paused')))
      ORDER BY j.started_at DESC, j.rowid DESC LIMIT 1`);
  const stmt = pickStmt;
  const pick = () => stmt.get(rowId, toolId, fingerprint, userId, runId) as AsyncJob | undefined;
  const seen = pick();
  if (!seen || seen.run_id === runId) return seen;
  return db.transaction(() => {
    const job = pick();
    if (!job || job.run_id === runId) return job;
    db.prepare(`UPDATE enrichment_async_jobs SET run_id = ?, updated_at = datetime('now')
      WHERE id = ? AND user_id = ?`).run(runId, job.id, userId);
    return { ...job, run_id: runId };
  }).immediate();
}

// A status check that says the job is still going, or gave no readable answer (failed). Returns the unreadable
// checks in a row.
export function noteCheck(
  userId: string, id: string, word: string | null, nextAt: number, answer: unknown, failed: boolean,
): number {
  return (db.prepare(`UPDATE enrichment_async_jobs SET checks = checks + 1,
      errors = CASE WHEN ? THEN errors + 1 ELSE 0 END, provider_status = COALESCE(?, provider_status),
      next_check_at = ?, answer_json = COALESCE(?, answer_json), updated_at = datetime('now')
    WHERE id = ? AND user_id = ? AND state = 'running' RETURNING errors`).pluck()
    .get(failed ? 1 : 0, word, nextAt, answer === undefined ? null : keptAnswer(answer), id, userId) as number) ?? 0;
}

// The job ended: done (results to add) or failed (nothing to add; the row says why).
export function endJob(
  userId: string, id: string, state: 'done' | 'failed', outcome: JobOutcome, word: string | null, now: number,
  answer: unknown, message: string | null = null,
): void {
  db.prepare(`UPDATE enrichment_async_jobs SET state = ?, outcome = ?, provider_status = COALESCE(?, provider_status),
      checks = checks + 1, errors = 0, ended_at = ?, next_check_at = ?, answer_json = COALESCE(?, answer_json),
      error_message = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ? AND state = 'running'`)
    .run(state, outcome, word, now, now, answer === undefined ? null : keptAnswer(answer), message, id, userId);
}

// In the row's result transaction: the job's results are written (or its failure), so it's never followed again.
export function markDelivered(userId: string, id: string): void {
  db.prepare(`UPDATE enrichment_async_jobs SET state = CASE WHEN state = 'failed' THEN state ELSE 'delivered' END,
      updated_at = datetime('now') WHERE id = ? AND user_id = ?`).run(id, userId);
}

// In the row's result transaction: the row failed with its job kept (asks that got nothing), so a rerun picks it
// up with fresh tries.
export function keepForRerun(userId: string, id: string): void {
  db.prepare("UPDATE enrichment_async_jobs SET errors = 0, updated_at = datetime('now') WHERE id = ? AND user_id = ?")
    .run(id, userId);
}

// Rows of a run whose job is still going or whose results are on their way (get_run, the app's run line). A run
// that ended (cancelled, done, failed) waits for nothing: its jobs are picked up by a later run or settled by the
// sweep.
export function waitingJobs(runId: string, userId: string): number {
  return db.prepare(`SELECT COUNT(*) FROM enrichment_async_jobs j
    WHERE j.run_id = ? AND j.state IN ('running', 'done') AND j.user_id = ?
      AND EXISTS (SELECT 1 FROM http_runs r WHERE r.id = j.run_id AND r.user_id = j.user_id
        AND r.status IN ('pending', 'running', 'paused'))`).pluck().get(runId, userId) as number;
}

// In the row's result transaction: what the row's result shows for its job, read now (the settle may have come
// since the job was read): the run that started it shows the settled charge, or the hold until then, which the
// settle corrects later in that run's row (enrich-async-settle.ts); any other run shows nothing (it paid nothing
// for the job).
export function jobRowCost(userId: string, id: string, runId: string): number {
  const j = db.prepare(`SELECT start_run_id, reserved_micro, settled_micro FROM enrichment_async_jobs
    WHERE id = ? AND user_id = ?`).get(id, userId) as
    { start_run_id: string; reserved_micro: number; settled_micro: number | null } | undefined;
  if (!j || j.start_run_id !== runId) return 0;
  return j.settled_micro ?? j.reserved_micro;
}

// A charge treg hadn't settled when its results were written: the settle sweep asks again soon (at), its waits
// starting over, so the hold doesn't count longer than it must.
export function settleSoon(userId: string, id: string, at: number): void {
  db.prepare(`UPDATE enrichment_async_jobs SET settle_check_at = ?, settle_checks = 0, updated_at = datetime('now')
    WHERE id = ? AND user_id = ? AND settled_micro IS NULL`).run(at, id, userId);
}

// Results that didn't come (the results tool or the file host failed): asked again at nextAt. Returns how many
// times in a row they failed.
export function noteResultError(userId: string, id: string, nextAt: number): number {
  return (db.prepare(`UPDATE enrichment_async_jobs SET errors = errors + 1, next_check_at = ?,
      updated_at = datetime('now') WHERE id = ? AND user_id = ? RETURNING errors`).pluck()
    .get(nextAt, id, userId) as number) ?? 0;
}
