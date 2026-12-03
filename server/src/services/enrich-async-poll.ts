// Free calls about a started job: its status and its results (services/enrich-async-step.ts, -results.ts). Each
// goes out with a fresh key, so treg never answers from an earlier ask. Status and results calls are free, so they
// skip the ledger (enrich-ledger.ts) and no hold is taken for them; one that reports a cost after all is recorded
// as any paid call is, and at a limit (a run that only follows its started jobs) it pauses the run there. An answer
// that isn't ok reads as no answer (the row's tries count it), whatever treg said about the call: a 404 for a job the
// provider forgot, a tool treg retired, a cap or a team rule is that job's matter, never the whole run's. Only a
// refused key or the balance stops the run, as on any call.
import { asyncRequest, jobStateOf } from '../lib/enrich-async';
import { classifyCall, detailOf, type CallVerdict } from '../lib/enrich-errors';
import { tregCall, type TregCallAnswer } from '../lib/treg-call';
import type { AsyncTool } from '../lib/enrich-async-tool';
import { recordCall } from './enrich-ledger';
import type { RunCtx } from './enrich-step';
import type { AsyncJob } from './enrich-async-jobs';

export interface Asked { ans: TregCallAnswer; verdict: CallVerdict | null }

// One free call: what=p (a status check) or r (a results ask), numbered n.
export async function askAbout(
  ctx: RunCtx, job: AsyncJob, toolId: string, req: ReturnType<typeof asyncRequest>, what: 'p' | 'r', n: number,
): Promise<Asked> {
  const key = `cbx1:${job.id}:${what}${n}:${Date.now().toString(36)}`;
  const ans = await tregCall(ctx.token, { ...req, idempotencyKey: key, routed: false, maxCostUsd: null, fresh: true });
  if (ans.meta.costMicro) {
    recordCall({
      userId: ctx.userId, sheetId: ctx.sheetId, runId: ctx.runId, rowId: job.row_id, statusColumn: ctx.statusColumn,
      toolId, attempt: `${what}${n}`, idempotencyKey: key, httpStatus: ans.status,
      tregErrorCode: ans.meta.tregError ? detailOf(ans.body).code : null, tier: null, meta: ans.meta,
    });
    if (ctx.atLimit && !ctx.halt) {
      ctx.halt = { ...ctx.atLimit };
      ctx.onHalt();
    }
  }
  const verdict = ans.incomplete ? null : classifyCall({
    status: ans.status, tregError: ans.meta.tregError, callId: ans.meta.callId,
    retryAfterSec: ans.meta.retryAfterSec, body: ans.body,
  }, false, ctx.providerNames);
  return { ans, verdict: aboutVerdict(verdict) };
}

// A free call's verdict as a job's matter: a refusal that would fail or pause the run (other than the key or the
// balance) fails only this ask, which counts as no answer.
export function aboutVerdict(v: CallVerdict | null): CallVerdict | null {
  if (v?.kind === 'fail_run' || (v?.kind === 'pause' && v.reason !== 'auth' && v.reason !== 'balance')) {
    return { kind: 'row_fail', message: v.message };
  }
  return v;
}

export function askStatus(ctx: RunCtx, t: AsyncTool, job: AsyncJob): Promise<Asked> {
  const req = asyncRequest({ toolId: t.spec.poll.toolId, method: t.pollMethod }, t.spec.poll.param, job.job_id);
  return askAbout(ctx, job, t.spec.poll.toolId, req, 'p', job.checks + 1);
}

// A refusal that stops the run (the key, the balance): recorded on ctx.halt as any call's. True when the run is
// halted (by this answer, or already: a row before it, a cost reported at a limit).
export function haltedBy(ctx: RunCtx, verdict: CallVerdict | null): boolean {
  if (ctx.halt) return true;
  if (verdict?.kind !== 'pause' && verdict?.kind !== 'fail_run') return false;
  if (!ctx.halt) {
    ctx.halt = { reason: verdict.kind === 'pause' ? verdict.reason : 'fail_run', message: verdict.message };
    ctx.onHalt();
  }
  return true;
}

// The status answer again, for a job that ended in an earlier pass (its results are read from the answer in hand,
// never a stored copy): the body when it still says the job ended well, 'stopped', or null (no readable answer).
export async function endedAnswer(
  ctx: RunCtx, t: AsyncTool, job: AsyncJob,
): Promise<{ body: unknown } | 'stopped' | null> {
  const { ans, verdict } = await askStatus(ctx, t, job);
  if (haltedBy(ctx, verdict)) return 'stopped';
  if (verdict?.kind !== 'ok') return null;
  const { state } = jobStateOf(t.spec, ans.body);
  return state === 'success' || state === 'billed_failure' ? { body: ans.body } : null;
}
