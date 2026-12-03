// A finished job's final charge. treg takes a hold when a job starts (the start's X-Treg-Cost-Micro is the hold,
// and the ledger counted it at once) and settles it when the job ends, by what the job delivered (leads with an
// email); a failed or timed-out job is released in full. No status or results answer reports it: treg's call
// record does, GET /calls/<start call id> (free, read-only; a paid check of 2026-12-02 saw a 9500 hold settle at
// 1900 there): async_task.status settled, released or timed_out, with settled_micro. The record also names the
// member and the key: only the cost fields are read, nothing of it is stored or logged. Cubex records ONE
// correction row (settled minus what it counted, often negative) through recordCall, dated at the start so that
// day's counter still equals the ledger, in the transaction that stores settled_micro (only while it is still
// unset, so a resume, a rerun and the settle sweep never settle twice). In the same transaction migration 078's
// trigger gives the access token that counted the hold the difference back (token_spend only ever adds rises on
// its own), and the starting run's result row for it, the one that shows the unsettled hold whatever the job's
// state (enrich-async-jobs.ts jobRowCost: a run that picked the job up shows nothing), moves by the same
// difference, once (that row may hold other calls' costs too: a waterfall's steps). A row written after the settle
// shows the settled charge itself; a starting run that never wrote one has no row to move.
import { db } from '../lib/db';
import { tregGetJson } from '../lib/treg';
import { readTregMeta } from '../lib/treg-meta';
import { recordCall } from './enrich-ledger';
import type { AsyncJob } from './enrich-async-jobs';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const micro = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);

// What treg says the job finally cost: a number once its task is settled, released or timed out; null otherwise
// (still pending, or a record that doesn't say: asked again later).
export function settledOf(body: unknown): number | null {
  const task = isObj(body) && isObj(body.async_task) ? body.async_task : null;
  const status = task && typeof task.status === 'string' ? task.status : null;
  if (status === 'released' || status === 'timed_out') return micro(task!.settled_micro) ?? 0;
  if (status === 'settled') return micro(task!.settled_micro);
  return null;
}

export type SettleAsk = { settled: number } | { gone: true } | { pending: true };

// Asks treg's call record once (free). gone: a call treg doesn't know (404).
export async function askSettled(token: string, callId: string): Promise<SettleAsk> {
  try {
    const res = await tregGetJson<Json>(`/calls/${encodeURIComponent(callId)}`, token);
    if (res.status === 404) return { gone: true };
    const settled = res.status === 200 ? settledOf(res.body) : null;
    if (settled !== null) return { settled };
  } catch { /* unreachable: asked again later */ }
  return { pending: true };
}

// Records the settled charge once, if treg has settled it. Returns it, or null (not yet: the sweep asks again). A
// call treg doesn't know keeps the hold as the cost, the safe side.
export async function settleJob(token: string, job: AsyncJob): Promise<number | null> {
  if (job.settled_micro !== null) return job.settled_micro;
  // No call id (an unmetered start): nothing was counted, so there is nothing to correct.
  if (!job.start_call_id) return storeSettled(job, job.reserved_micro);
  const asked = await askSettled(token, job.start_call_id);
  if ('settled' in asked) return storeSettled(job, asked.settled);
  if ('gone' in asked) return storeSettled(job, job.reserved_micro);
  return null;
}

export function storeSettled(job: AsyncJob, settled: number): number {
  db.transaction(() => {
    const claimed = db.prepare(`UPDATE enrichment_async_jobs SET settled_micro = ?, updated_at = datetime('now')
      WHERE id = ? AND user_id = ? AND settled_micro IS NULL`).run(settled, job.id, job.user_id).changes;
    const delta = settled - job.reserved_micro;
    if (!claimed || delta === 0) return;
    recordCall({
      userId: job.user_id, sheetId: job.sheet_id, runId: job.start_run_id, rowId: job.row_id,
      statusColumn: job.status_column, toolId: job.tool_id, attempt: 's1', idempotencyKey: job.idempotency_key,
      httpStatus: 200, tregErrorCode: null, tier: null,
      meta: { ...readTregMeta({}), callId: job.start_call_id, costMicro: delta, originalCostMicro: job.reserved_micro },
    }, new Date(job.started_at));
    // The access token: a rise reaches it through migration 042's trigger, a fall through 078's (the claim above).
    // The result row showing the hold: its cost moves by the difference (to the micro).
    db.prepare(`UPDATE http_results SET cost_usd = ROUND(MAX(0, IFNULL(cost_usd, 0) + ?), 6),
      updated_at = datetime('now')
      WHERE run_id = ? AND user_id = ? AND row_index = (SELECT row_index FROM rows WHERE id = ? AND user_id = ?)`)
      .run(delta / 1e6, job.start_run_id, job.user_id, job.row_id, job.user_id);
  }).immediate();
  job.settled_micro = settled;
  return settled;
}
