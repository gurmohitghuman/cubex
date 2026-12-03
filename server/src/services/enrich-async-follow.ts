// Following a running job of a tool that answers later (services/enrich-async-step.ts): one status check when it is
// due, and what the answer means. The tool's own "still going" answer (an error status its catalog names, such as
// apollo's 404 result_pending) is progress and never counts as an error. No readable answer (a 502, a timeout, any
// refusal other than the key or the balance) is never taken as "still going": past the most tries in a row the row
// fails with its job kept, so a rerun asks again at no charge. When those answers say the job can't be found (a 404
// or 410: the provider or treg forgot it), asking again can't help: the job ends as gone and the row says a rerun
// starts a new one. Past its time limit a job gets one more check (at once, unless the last got no readable
// answer: then when due): treg has given it up by then, so a readable "still going", a "can't find it" or the most
// unreadable tries end it as expired, while an answer that it ended is taken as any other. treg releases the hold of
// a job that never finished; the settle sweep records what treg says it finally cost.
import { ENRICH_ASYNC_MAX_POLL_ERRORS } from '../lib/constants';
import { checkEveryMs, isPendingAnswer, jobStateOf, type AsyncSpec } from '../lib/enrich-async';
import { verdictCells } from '../lib/enrich-outcome';
import type { AsyncTool } from '../lib/enrich-async-tool';
import type { RunCtx } from './enrich-step';
import { endJob, EXPIRED, loadJob, noteCheck, type AsyncJob } from './enrich-async-jobs';
import { askStatus, haltedBy } from './enrich-async-poll';
import { runCostOf, type AsyncRowOut } from './enrich-async-results';

export const UNREADABLE = "treg couldn't read the job's status after several tries. A rerun asks again; the job is "
  + 'kept, at no new charge.';
export const GONE = "treg can't find the provider's job anymore. A rerun starts a new job, charged again.";
export const failedJob = (word: string | null) =>
  `The provider's job failed${word ? ` (${word.slice(0, 40)})` : ''}. treg charges nothing for it.`;

// A status answer that says the job ended: recorded. Returns whether it ended.
export function ended(spec: AsyncSpec, job: AsyncJob, body: unknown, now: number): boolean {
  const { state, word } = jobStateOf(spec, body);
  if (state === 'success' || state === 'billed_failure') endJob(job.user_id, job.id, 'done', state, word, now, body);
  else if (state === 'failure') endJob(job.user_id, job.id, 'failed', 'failure', word, now, body, failedJob(word));
  else return false;
  return true;
}

// One status check. 'stopped': a refusal that stops the run. Otherwise the answer in hand when it says the job
// ended, the unreadable checks in a row, and whether this answer said the job can't be found.
async function pollJob(
  ctx: RunCtx, t: AsyncTool, job: AsyncJob,
): Promise<'stopped' | { body?: unknown; errors: number; gone: boolean }> {
  const { ans, verdict } = await askStatus(ctx, t, job);
  const now = Date.now();
  if (!ans.incomplete && isPendingAnswer(t.spec, ans.status, ans.body)) {
    return { errors: noteCheck(job.user_id, job.id, null, now + checkEveryMs(t.spec), undefined, false), gone: false };
  }
  if (haltedBy(ctx, verdict)) return 'stopped';
  if (verdict?.kind === 'ok' && ended(t.spec, job, ans.body, now)) return { body: ans.body, errors: 0, gone: false };
  const readable = verdict?.kind === 'ok';
  const errors = noteCheck(job.user_id, job.id, readable ? jobStateOf(t.spec, ans.body).word : null,
    now + checkEveryMs(t.spec), readable ? ans.body : undefined, !readable);
  return { errors, gone: !readable && !ans.incomplete && (ans.status === 404 || ans.status === 410) };
}

// The job followed one step: { job } once it is no longer running (its answer in hand when this check got it), a
// time to look again, a row result (the row fails with its job kept), or null (the run stopped).
export async function followJob(
  ctx: RunCtx, t: AsyncTool, job: AsyncJob,
): Promise<{ job: AsyncJob; body?: unknown } | AsyncRowOut> {
  const now = Date.now();
  const old = now - job.started_at > t.spec.maxAgeS * 1000;
  if (job.next_check_at > now && (!old || job.errors > 0)) return { waiting: job.next_check_at };
  const checked = await pollJob(ctx, t, job);
  if (checked === 'stopped') return null;
  const after = loadJob(ctx.userId, job.id) ?? job;
  if (after.state !== 'running') return { job: after, body: checked.body };
  const capped = checked.errors >= ENRICH_ASYNC_MAX_POLL_ERRORS;
  if (old && (checked.gone || capped || checked.errors === 0)) {
    endJob(job.user_id, job.id, 'failed', 'expired', null, Date.now(), undefined, EXPIRED);
  } else if (capped && checked.gone) {
    endJob(job.user_id, job.id, 'failed', 'gone', null, Date.now(), undefined, GONE);
  } else if (capped) {
    // It shows what this run spent on the job (the hold, if it started it).
    return { result: { cells: verdictCells('row_fail', UNREADABLE), stored: undefined,
      costMicro: runCostOf(ctx, after) }, after: 'retry', jobId: job.id };
  } else return { waiting: after.next_check_at };
  return { job: loadJob(ctx.userId, job.id) ?? after };
}
