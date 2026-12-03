// One row of a tool that answers later (async). Each pass of the run's loop moves the row's job one step: start it
// (or pick up the job an earlier run of the same request started, whatever its age), ask its status when it is
// due (enrich-async-follow.ts), and once it has ended try treg's settled charge once (enrich-async-settle.ts; the
// settle sweep asks again later) and write its results from the answer in hand (enrich-async-results.ts). A row
// whose job is still going stays ⏳ and says when to look again: the run parks until the soonest one
// (enrich-runner.ts), giving its job slot back meanwhile. Stop and cancel never call treg: a job it is billing runs
// on, a later run of the same request picks it up again, and the sweep settles its charge if none does. A job
// picked up past its time limit is asked about first (status checks are free, and most jobs finish in a minute):
// only one treg has given up starts a new job, in the same visit, under a new key.
import { ENRICH_ASYNC_FIRST_CHECK_MS, ENRICH_ASYNC_SETTLE_SOON_MS } from '../lib/constants';
import { jobIdOf } from '../lib/enrich-async';
import { requestFingerprint, type BuiltRequest } from '../lib/enrich-request';
import { rowParts } from '../lib/enrich-reuse-key';
import { verdictCells } from '../lib/enrich-outcome';
import type { EnrichRunConfig } from '../lib/enrich-run-config';
import { runStep, type RunCtx } from './enrich-step';
import {
  adoptJob, insertJob, jobForKey, loadJob, nextJobNumber, settleSoon, type AsyncJob,
} from './enrich-async-jobs';
import { ended, followJob } from './enrich-async-follow';
import { settleJob } from './enrich-async-settle';
import { jobResults, type AsyncRowOut } from './enrich-async-results';
import type { EnrichRow } from './enrich-row';
import type { HTTPRunRow } from './http-runner-status';

export type { AsyncRowOut } from './enrich-async-results';
type Built = Extract<BuiltRequest, { ok: true }>;

export const NO_JOB = "The provider's answer named no job to follow, so there are no results to add.";
const ok2xx = (status: number | null) => status !== null && status >= 200 && status <= 299;
const rowFail = (message: string, costMicro: number): AsyncRowOut =>
  ({ result: { cells: verdictCells('row_fail', message), stored: undefined, costMicro } });

// The start: the tool's own call, its key and retries as any paid call's (enrich-step.ts). Its key counts on from
// the jobs this row started before (nextJobNumber), so it never matches one an earlier job holds (a resume past
// treg's replay window would otherwise start, and pay for, a second job no record follows; a key treg still
// replays would answer an old job). The job record is written with its
// ledger row. A start that is already over (some tools answer at once) ends the job there, its answer in hand.
async function startJob(
  ctx: RunCtx, config: EnrichRunConfig, row: EnrichRow, built: Built, fp: string,
): Promise<{ job: AsyncJob; body: unknown } | AsyncRowOut> {
  const e = config.enrichment;
  const spec = e.async!.spec;
  const rowId = row.rowId as string;
  const parts = rowParts(config, built);
  const attempt = `j${nextJobNumber(ctx.userId, rowId, e.toolId)}`;
  let got: { key: string; jobId: string } | null = null;
  const record = (key: string, callId: string | null, jobId: string, reservedMicro: number, body: unknown) => {
    const now = Date.now();
    insertJob({
      userId: ctx.userId, sheetId: ctx.sheetId, rowId, runId: ctx.runId, statusColumn: ctx.statusColumn,
      toolId: e.toolId, fingerprint: fp, key, callId, jobId, reservedMicro, startedAt: now,
      nextCheckAt: now + ENRICH_ASYNC_FIRST_CHECK_MS, answer: body,
    });
    got = { key, jobId };
  };
  const r = await runStep(ctx, {
    toolId: e.toolId, attempt, rowIndex: row.rowIndex, rowId, parts, sameKey: `job:${row.rowIndex}`,
    request: { ...parts, routed: false, maxCostUsd: e.maxCostPerRowUsd, stopAtFirst: false, fresh: e.fresh },
    missStatuses: e.toolSnapshot.missStatuses,
    onRecorded: (ans, key, _attempt, rec) => {
      const jobId = ok2xx(ans.status) && !ans.meta.tregError ? jobIdOf(spec, ans.body) : null;
      if (jobId) record(key, ans.meta.callId, jobId, rec.rowMicro, ans.body);
    },
  });
  if (r.kind === 'row_skip' || r.kind === 'row_fail') {
    return { result: { cells: verdictCells(r.kind, r.message), stored: undefined, costMicro: r.costMicro } };
  }
  if (r.kind !== 'answer') return null;
  if (!got) {
    // treg answered with no call id and no cost (nothing for the ledger): the job is recorded here.
    const jobId = jobIdOf(spec, r.body);
    if (!jobId) return rowFail(NO_JOB, r.costMicro);
    record(`${attempt}:unmetered:${Date.now().toString(36)}`, null, jobId, 0, r.body);
  }
  const { key, jobId } = got as unknown as { key: string; jobId: string };
  const job = jobForKey(ctx.userId, key, jobId);
  if (!job) return rowFail(NO_JOB, r.costMicro);
  if (job.state === 'running' && job.checks === 0) ended(spec, job, r.body, Date.now());
  return { job: loadJob(ctx.userId, job.id) ?? job, body: r.body };
}

// The row's step: a result to write, a time to look again, or null (the run stopped; the row stays ⏳).
export async function asyncRow(
  ctx: RunCtx, run: HTTPRunRow, config: EnrichRunConfig, row: EnrichRow, built: Built, freeOnly: boolean,
): Promise<AsyncRowOut> {
  const e = config.enrichment;
  const t = e.async!;
  if (!row.rowId) return rowFail(NO_JOB, 0);
  const fp = requestFingerprint(rowParts(config, built)).slice(0, 32);
  let job = adoptJob(ctx.userId, row.rowId, e.toolId, fp, ctx.runId) ?? null;
  // The answer that said the job ended, when this pass got it (its results are read from it).
  let body: unknown;
  for (;;) {
    if (!job) {
      // A limit stopped the run: following a job is free, starting one isn't.
      if (freeOnly) return null;
      const started = await startJob(ctx, config, row, built, fp);
      if (!started || !('job' in started)) return started;
      job = started.job;
      if (job.state !== 'running') body = started.body;
    }
    if (job.state !== 'running') break;
    const followed = await followJob(ctx, t, job);
    if (!followed || !('job' in followed)) return followed;
    ({ job, body } = followed);
    // Another run's job that treg gave up past its time limit: another job of the same request still to deliver is
    // taken over, else a new one starts now, under a new key (each pick leaves the jobs that ended, so this ends).
    // This run's own job ends there: its row says it never finished.
    if (job.outcome !== 'expired' || job.start_run_id === ctx.runId) break;
    job = adoptJob(ctx.userId, row.rowId, e.toolId, fp, ctx.runId) ?? null;
  }
  if (ctx.stopped() || ctx.halt) return null;
  // Results that didn't come are asked again later.
  if (job.state === 'done' && job.errors > 0 && job.next_check_at > Date.now()) return { waiting: job.next_check_at };
  // The settled charge, asked once here (free). Not settled yet: the settle sweep asks again soon, its waits
  // starting over (a long job's earlier asks pushed them out), so the hold counts no longer than it must.
  if (job.settled_micro === null && await settleJob(ctx.token, job) === null) {
    settleSoon(job.user_id, job.id, Date.now() + ENRICH_ASYNC_SETTLE_SOON_MS);
  }
  return jobResults(ctx, run, config, row, job, body);
}
