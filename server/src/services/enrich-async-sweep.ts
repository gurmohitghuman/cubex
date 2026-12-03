// The settle sweep for tools that answer later (migration 078): an API-process loop (every ENRICH_ASYNC_SWEEP_MS,
// started at boot) that settles the holds no run follows to the end: a cancelled run never resumed, a deleted row
// or sheet, inputs changed before a rerun, a waterfall's pending job, a job delivered before treg settled it. It
// asks treg's call record of each job past ENRICH_ASYNC_SWEEP_AGE_MS whose charge isn't settled (GET /calls/<id>:
// free, read-only; it never calls anything paid), or sooner when its results were written before treg settled it
// (settle_check_at, enrich-async-step.ts), a batch per look, waiting longer each time one is still pending,
// and corrects the ledger and the counters exactly as a run does (enrich-async-settle.ts storeSettled). A call treg
// doesn't know, or one still unsettled after ENRICH_ASYNC_SETTLE_GIVE_UP_MS, keeps its hold as the cost. Its
// state is the job records (settle_check_at, set when the job starts), so it carries on after a restart; jobs that
// ended are asked first, then the rest in the order they fall due. Each look also prunes, a slice at a time:
// settled records of jobs delivered or failed more than ENRICH_ASYNC_KEEP_DAYS ago, of any job that long past the
// longest time limit (treg gave it up long before), and of rows that are gone (their sheet purged, or deleted with
// no rows of the sheet left in the trash); and staged result parts no read will release.
import { db } from '../lib/db';
import {
  ENRICH_ASYNC_GONE_SCAN, ENRICH_ASYNC_KEEP_DAYS, ENRICH_ASYNC_MAX_AGE_CAP_S, ENRICH_ASYNC_SETTLE_GIVE_UP_MS,
  ENRICH_ASYNC_SWEEP_BATCH, ENRICH_ASYNC_SWEEP_FIRST_WAIT_MS, ENRICH_ASYNC_SWEEP_MAX_WAIT_MS,
  ENRICH_ASYNC_SWEEP_MS, TRASH_SLICE_ROWS,
} from '../lib/constants';
import { getTregToken } from './treg-key';
import { askSettled, storeSettled } from './enrich-async-settle';
import type { AsyncJob } from './enrich-async-jobs';

const DAY_MS = 24 * 3600_000;

function waitMore(job: AsyncJob, now: number): void {
  const wait = Math.min(ENRICH_ASYNC_SWEEP_FIRST_WAIT_MS * 2 ** Math.min(job.settle_checks, 20),
    ENRICH_ASYNC_SWEEP_MAX_WAIT_MS);
  db.prepare(`UPDATE enrichment_async_jobs SET settle_check_at = ?, settle_checks = settle_checks + 1,
      updated_at = datetime('now') WHERE id = ? AND user_id = ? AND settled_micro IS NULL`)
    .run(now + wait, job.id, job.user_id);
}

// The records due an ask (settle_check_at is set when a job starts, never NULL). Jobs that ended come first (treg
// has most likely settled them by then, and their holds still count), then every due record in the order it fell
// due. Two reads of the unsettled indexes, so a backlog is never sorted whole.
export function dueJobs(now: number): AsyncJob[] {
  const n = ENRICH_ASYNC_SWEEP_BATCH;
  const ended = db.prepare(`SELECT * FROM enrichment_async_jobs WHERE settled_micro IS NULL AND state <> 'running'
    AND settle_check_at <= ? ORDER BY settle_check_at LIMIT ?`).all(now, n) as AsyncJob[];
  if (ended.length >= n) return ended;
  const taken = new Set(ended.map(j => j.id));
  const rest = (db.prepare(`SELECT * FROM enrichment_async_jobs WHERE settled_micro IS NULL AND settle_check_at <= ?
    ORDER BY settle_check_at, started_at LIMIT ?`).all(now, n) as AsyncJob[]).filter(j => !taken.has(j.id));
  return [...ended, ...rest].slice(0, n);
}

// One look: up to a batch of job records asked about. Returns how many were settled.
export async function settleRound(now = Date.now()): Promise<number> {
  let settled = 0;
  for (const job of dueJobs(now)) {
    // Nothing counted (an unmetered start), or asked long enough: the hold stays the cost.
    if (!job.start_call_id || now - job.started_at > ENRICH_ASYNC_SETTLE_GIVE_UP_MS) {
      storeSettled(job, job.reserved_micro);
      settled++;
      continue;
    }
    const token = getTregToken(job.user_id);
    if (!token) { waitMore(job, now); continue; }
    const asked = await askSettled(token, job.start_call_id);
    if ('pending' in asked) { waitMore(job, now); continue; }
    storeSettled(job, 'settled' in asked ? asked.settled : job.reserved_micro);
    settled++;
  }
  return settled;
}

// Where the gone-row prune goes on from (a record's rowid); from the start again after a restart.
let goneAfter = 0;

// Settled records whose row is gone, among the next ENRICH_ASYNC_GONE_SCAN records (by primary key lookups). A row
// in the trash isn't gone: a restore brings it back, and its rerun picks the job up. Any rows the sheet has in the
// trash keep its records here (found by idx_trash_items_sheet; an index of trashed rows by id would cost every
// deleted row a write); they still go by age.
function pruneGone(): number {
  const page = db.prepare(`SELECT j.rowid AS k, (j.settled_micro IS NOT NULL AND NOT EXISTS (SELECT 1 FROM rows r
      WHERE r.id = j.row_id AND r.user_id = j.user_id) AND NOT EXISTS (SELECT 1 FROM trash_items t
      WHERE t.sheet_id = j.sheet_id AND t.kind = 'rows' AND t.user_id = j.user_id)) AS gone
    FROM enrichment_async_jobs j WHERE j.rowid > ? ORDER BY j.rowid LIMIT ?`).all(goneAfter, ENRICH_ASYNC_GONE_SCAN) as
    Array<{ k: number; gone: number }>;
  const gone = page.filter(p => p.gone === 1).map(p => p.k).slice(0, TRASH_SLICE_ROWS);
  const end = gone.length === TRASH_SLICE_ROWS ? gone[gone.length - 1] : page[page.length - 1]?.k;
  goneAfter = page.length < ENRICH_ASYNC_GONE_SCAN && gone.length < TRASH_SLICE_ROWS ? 0 : end ?? 0;
  if (gone.length === 0) return 0;
  return db.prepare('DELETE FROM enrichment_async_jobs WHERE rowid IN (SELECT value FROM json_each(?))')
    .run(JSON.stringify(gone)).changes;
}

// One slice of each prune. Returns how many records and parts went.
export function pruneRound(now = Date.now()): number {
  const before = now - ENRICH_ASYNC_KEEP_DAYS * DAY_MS;
  const jobs = db.prepare(`DELETE FROM enrichment_async_jobs WHERE rowid IN (SELECT rowid FROM enrichment_async_jobs
    WHERE settled_micro IS NOT NULL AND started_at < ? AND (state IN ('delivered', 'failed') OR started_at < ?)
    LIMIT ?)`).run(before, before - ENRICH_ASYNC_MAX_AGE_CAP_S * 1000, TRASH_SLICE_ROWS).changes + pruneGone();
  // Staged parts are released or dropped by the read that staged them: older ones were left by a stop, a restart
  // or a run that ended, and the next try reads the file again under a read of its own.
  const parts = db.prepare(`DELETE FROM enrichment_list_items WHERE rowid IN (SELECT li.rowid
    FROM enrichment_list_items li WHERE li.async_read IS NOT NULL AND li.status = 'pending'
      AND li.wait_reason = 'staged' AND (li.created_at < datetime(?, 'unixepoch') OR NOT EXISTS (SELECT 1
        FROM http_runs r WHERE r.id = li.run_id AND r.user_id = li.user_id AND r.status IN ('pending', 'running')))
    LIMIT ?)`).run(Math.floor((now - DAY_MS) / 1000), TRASH_SLICE_ROWS).changes;
  return jobs + parts;
}

let sweeping = false;

export async function sweepAsyncJobs(): Promise<void> {
  if (sweeping) return;
  sweeping = true;
  try {
    await settleRound();
    pruneRound();
  } finally {
    sweeping = false;
  }
}

let timer: ReturnType<typeof setInterval> | null = null;

export function startAsyncSweepLoop(): void {
  if (timer) return;
  const look = () => {
    void sweepAsyncJobs().catch(err => console.error('Settling answered-later jobs failed this round:', err));
  };
  look();
  timer = setInterval(look, ENRICH_ASYNC_SWEEP_MS);
  timer.unref?.();
}
