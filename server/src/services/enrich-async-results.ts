// A finished job's results, as the row's result (services/enrich-async-step.ts). A failed or expired job fails the
// row in plain words. Otherwise the results are read from an answer in hand, in the pass that receives it, through
// the same code a call that answers at once goes through (enrich-row-result.ts answered): a field of the status
// answer (asked again, free, when the job ended in an earlier pass), the free results tool's JSON answer, or a CSV
// file either links to on the provider's file host, read as it streams (enrich-async-file.ts) into staged journal
// parts of this job (enrich-async-journal.ts) that the row's write releases. Stored copies keep their usual caps;
// a cap never decides a cell. Results that don't come are asked again a few times, free; then the row fails and
// keeps the job, so a rerun asks again at no charge. The row's cost is what this run spent on it: the hold (or the
// settled charge) for the run that started the job, nothing for a run that picked it up.
import { ENRICH_ASYNC_MAX_POLL_ERRORS, ENRICH_ASYNC_MIN_CHECK_MS, ENRICH_ASYNC_SAMPLE_ROWS } from '../lib/constants';
import { asyncRequest, readDotted, withoutSignedLinks } from '../lib/enrich-async';
import { verdictCells, withCubex } from '../lib/enrich-outcome';
import { readTregMeta } from '../lib/treg-meta';
import { MAX_REASON_CELL } from '../lib/enrich-cells';
import { copyValues } from '../lib/enrich-list';
import type { EnrichRunConfig } from '../lib/enrich-run-config';
import { answered, type RowResult } from './enrich-row-result';
import { noteResultError, type AsyncJob } from './enrich-async-jobs';
import { readResultsFile, type FileRecord } from './enrich-async-file';
import { dropStaged, newRead, stagePart } from './enrich-async-journal';
import { askAbout, endedAnswer, haltedBy } from './enrich-async-poll';
import type { RunCtx } from './enrich-step';
import type { EnrichRow } from './enrich-row';
import type { HTTPRunRow } from './http-runner-status';

// A result to write, a time to look again, or null (the run stopped; the row stays ⏳). jobId: the job it is about;
// staged: the read whose staged parts hold its results; after: what the write does to the job (delivered: never
// followed again; retry: kept, with fresh tries for a rerun).
export type AsyncRowOut =
  | { result: RowResult; jobId?: string; staged?: string; after?: 'delivered' | 'retry' }
  | { waiting: number }
  | null;

export const NO_DEST = 'Rows not added: the sheet for them was deleted.';
export const NO_SHEET = 'This run has no sheet to add the results to.';
export const READ_AGAIN = "treg couldn't read the finished job again.";
const KEPT = ' A rerun asks again; the job is kept, at no new charge.';
// Results that didn't come, in the row's words: what happened (cut when long, such as a file host's error) and that
// a rerun asks again, all within the cell.
export function retryText(message: string): string {
  const room = MAX_REASON_CELL - KEPT.length;
  const one = message.replace(/\s+/g, ' ').trim();
  return `${one.length > room ? `${one.slice(0, room - 1)}…` : one}${KEPT}`;
}

const ok2xx = (status: number | null) => status !== null && status >= 200 && status <= 299;
const failed = (message: string, costMicro: number): RowResult =>
  ({ cells: verdictCells('row_fail', message), stored: undefined, costMicro });

// The row's result from an answer in hand; its stored copy without signed links (the cells keep what came).
function deliver(config: EnrichRunConfig, body: unknown, cost: number): RowResult {
  const r = answered(config, false, body, { ...readTregMeta({}), costMicro: cost }, null, cost);
  return { ...r, stored: withoutSignedLinks(r.stored) };
}

// What this run spent on the row's job: the run that started it counted the hold (corrected once settled). The
// row's written cost is read again in its result transaction (enrich-async-jobs.ts jobRowCost).
export const runCostOf = (ctx: RunCtx, job: AsyncJob): number =>
  (job.start_run_id === ctx.runId ? job.settled_micro ?? job.reserved_micro : 0);

function retryLater(ctx: RunCtx, job: AsyncJob, message: string): AsyncRowOut {
  if (noteResultError(job.user_id, job.id, Date.now() + ENRICH_ASYNC_MIN_CHECK_MS) < ENRICH_ASYNC_MAX_POLL_ERRORS) {
    return { waiting: Date.now() + ENRICH_ASYNC_MIN_CHECK_MS };
  }
  return { result: failed(retryText(message), runCostOf(ctx, job)), jobId: job.id, after: 'retry' };
}

// The results tool's answer (free), or what to do instead.
async function askResults(
  ctx: RunCtx, config: EnrichRunConfig, job: AsyncJob, status: unknown,
): Promise<{ body: unknown } | { out: AsyncRowOut }> {
  const t = config.enrichment.async!;
  const f = t.fetch!;
  const p = (t.spec.result as { fetch: { param: Parameters<typeof asyncRequest>[1]; valueFrom: string } }).fetch;
  const from = p.valueFrom === t.spec.idFrom ? job.job_id : readDotted(status, p.valueFrom);
  const value = typeof from === 'string' || typeof from === 'number' ? String(from) : job.job_id;
  const req = asyncRequest({ toolId: f.toolId, method: f.method }, p.param, value, f.query);
  const { ans, verdict } = await askAbout(ctx, job, f.toolId, req, 'r', job.errors + 1);
  if (haltedBy(ctx, verdict)) return { out: null };
  if (!ok2xx(ans.status) || ans.meta.tregError || ans.incomplete) {
    return { out: retryLater(ctx, job, `The provider's results tool answered ${ans.status ?? 'nothing'}.`) };
  }
  return { body: ans.body };
}

export async function jobResults(
  ctx: RunCtx, run: HTTPRunRow, config: EnrichRunConfig, row: EnrichRow, job: AsyncJob, inHand: unknown,
): Promise<AsyncRowOut> {
  const t = config.enrichment.async!;
  const cost = runCostOf(ctx, job);
  if (job.state === 'failed') {
    return { result: failed(job.error_message ?? "The provider's job failed.", cost), jobId: job.id,
      after: 'delivered' };
  }
  // The status answer, when the results (or the results tool's input) are read from it.
  const fetchSpec = 'fetch' in t.spec.result ? t.spec.result.fetch : null;
  let status = inHand;
  if (status === undefined && (!t.fetch || t.file || (fetchSpec && fetchSpec.valueFrom !== t.spec.idFrom))) {
    const again = await endedAnswer(ctx, t, job);
    if (again === 'stopped') return null;
    if (!again) return retryLater(ctx, job, READ_AGAIN);
    status = again.body;
  }
  let holder = status;
  if (t.fetch) {
    const asked = await askResults(ctx, config, job, status);
    if ('out' in asked) return asked.out;
    holder = asked.body;
  }
  if (!t.file) {
    const results = t.fetch ? holder : readDotted(holder, (t.spec.result as { path: string }).path);
    return { result: deliver(config, results, cost), jobId: job.id, after: 'delivered' };
  }
  const url = readDotted(holder, t.file.urlPath);
  if (typeof url !== 'string' || !url) return retryLater(ctx, job, "The provider's answer gave no file link.");
  const list = config.enrichment.list;
  if (!list) return { result: failed(NO_SHEET, cost), jobId: job.id };
  const copy = copyValues(list, row.data);
  // Its own read: another read of this job (a worker of this run still reading, or another run) keeps its parts.
  const readId = newRead();
  let sample: FileRecord[] = [];
  let lost = false;
  const read = await readResultsFile(url, part => {
    if (ctx.stopped() || ctx.halt) return false;
    const room = ENRICH_ASYNC_SAMPLE_ROWS - sample.length;
    if (room > 0) sample = sample.concat(part.slice(0, room));
    if (!stagePart(run, job, readId, part, copy)) { lost = true; return false; }
    return true;
  });
  if ('error' in read) {
    dropStaged(job.user_id, readId);
    // Nowhere to add them: the row fails, and the job stays ended, for a rerun with a sheet to add them to.
    if (lost) return { result: failed(NO_DEST, cost), jobId: job.id };
    if (read.error === 'stopped') return null;
    return retryLater(ctx, job, read.error);
  }
  const around = status && typeof status === 'object' && !Array.isArray(status) ? status : {};
  // The status answer's fields (its signed links cut: they die soon) and the first results, for the field picker.
  const body = withCubex({ ...(withoutSignedLinks(around) as object), results: sample },
    { results_total: read.rows, ...(read.cut ? { results_cut: true } : {}) });
  const r = deliver(config, body, cost);
  // No rows: as any list answer with none (earlier rows of the row are replaced by nothing).
  if (read.rows === 0) return { result: { ...r, items: [], answered: true }, jobId: job.id, after: 'delivered' };
  return { result: { ...r, items: undefined }, jobId: job.id, staged: readId, after: 'delivered' };
}
