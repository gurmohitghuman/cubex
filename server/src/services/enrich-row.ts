// One enrichment row: build treg's request from the row's cells, reuse a found
// answer to the same lookup an earlier run stored (services/enrich-reuse.ts) or
// call it (one step, or the Verified work email loop), then write the result. A row whose
// run was stopped meanwhile (paused, cancelled, a limit, an unreachable treg)
// writes nothing and keeps its ⏳, so the resume picks it up and re-sends the
// same Idempotency-Key: treg replays a paid answer for free.
import { buildRequest, idempotencyKey, type BuiltRequest } from '../lib/enrich-request';
import { readTregMeta } from '../lib/treg-meta';
import { inputTemplates, type EnrichRunConfig } from '../lib/enrich-run-config';
import { missingCells, verdictCells } from '../lib/enrich-outcome';
import { copyValues } from '../lib/enrich-list';
import type { TregMeta } from '../lib/treg-meta';
import { failedCell, type RowCells } from '../lib/enrich-cells';
import { trimAnswer } from '../lib/answer-trim';
import {
  answerPathsOf, freshBody, reusableAnswer, reusedEmailCells, reuseKeyOf, rowParts, wholeFor, withNotes,
} from '../lib/enrich-reuse-key';
import { keyScope, runStep, type RunCtx, type StepResult } from './enrich-step';
import { verifiedEmailRow } from './enrich-verified-email';
import { recoverPaidAnswer } from './enrich-recover';
import { recordCall } from './enrich-ledger';
import { findReusable, reuseSince } from './enrich-reuse';
import { listCopiesNow } from '../lib/list-day-copy';
import { writeEnrichmentResult } from './enrich-row-write';
import { answered, type RowResult } from './enrich-row-result';
import { asyncRow, type AsyncRowOut } from './enrich-async-step';
import { jobRowCost, keepForRerun, markDelivered } from './enrich-async-jobs';

export type { RowResult } from './enrich-row-result';
import type { HTTPRunRow } from './http-runner-status';
import type { RowStamp } from '../lib/run-inputs/stamp';

// stamp: what the row's result is made from (lib/run-inputs), written with it.
export interface EnrichRow { rowIndex: number; rowId: string | null; data: Record<string, string>; stamp?: RowStamp }

// A reused answer's headers: nothing was called, so nothing was charged.
const REUSED_META: TregMeta = { ...readTregMeta({}), costMicro: 0 };

// A found answer to the same lookup an earlier run stored, read into this
// row's cells at $0 (null: none young enough, reuse is off for the run, or the
// answer lost a part this run reads, a cut or pruned raw part: then it calls).
function reusedRow(ctx: RunCtx, config: EnrichRunConfig, built: Built): RowResult | null {
  const since = reuseSince(ctx.reuseDays ?? 0);
  if (!since) return null;
  const found = findReusable(ctx.userId, reuseKeyOf(config, built), since, ctx.runId);
  if (!found || !wholeFor(answerPathsOf(config), found.notes)) return null;
  if (config.enrichment.email) {
    const cells = reusedEmailCells(found.body, found.from);
    if (!cells) return null;
    return { cells, stored: withNotes(trimAnswer(cells.answer, true), found.notes), costMicro: 0, reused: true };
  }
  const routed = config.enrichment.kind === 'waterfall';
  const r = answered(config, routed, freshBody(found.body), REUSED_META, null, 0, found.from);
  return { ...r, stored: withNotes(r.stored, found.notes), reused: true };
}

type Built = Extract<BuiltRequest, { ok: true }>;

// The request a row sends, or the cells for a row that can't send one.
export function rowRequest(
  config: EnrichRunConfig, row: EnrichRow, columns: string[],
): { built: Built } | { cells: RowCells } {
  const e = config.enrichment;
  const built = buildRequest(e.toolSnapshot, inputTemplates(config), row.data,
    { cleanDomains: e.cleanDomains, columns });
  if (built.ok) return { built };
  if ('missing' in built) return { cells: missingCells(built.missing) };
  return { cells: failedCells(built.invalid) };
}

const failedCells = (reason: string): RowCells =>
  ({ status: 'failed', statusCell: failedCell(reason), answer: null, fill: 'none', reason });

// One call for the run's tool, read into cells.
async function singleStep(
  ctx: RunCtx, config: EnrichRunConfig, row: EnrichRow, built: Built,
): Promise<RowResult | null> {
  const e = config.enrichment;
  const routed = e.kind === 'waterfall';
  const route = routed ? e.route : { prefer: [], exclude: [], stopAtFirst: false };
  const parts = rowParts(config, built);
  if (!routed) {
    const recovered = await recoverPaidAnswer(ctx, row.rowId, row.rowIndex, e.toolId, parts);
    if (recovered) {
      // Recorded as a free replay: the first charge is already in the ledger
      // (and in this run's spend when this run paid it), so nothing moves.
      const meta = { ...readTregMeta({}), callId: recovered.callId, costMicro: 0, replay: true };
      const at = keyScope(ctx, row.rowIndex, row.rowId);
      recordCall({
        userId: ctx.userId, sheetId: ctx.sheetId, runId: ctx.runId, rowId: row.rowId,
        statusColumn: ctx.statusColumn, toolId: e.toolId,
        attempt: 't1', idempotencyKey: idempotencyKey(at.scope, at.row, 't1', parts), httpStatus: 200,
        tregErrorCode: null, tier: null, meta,
      });
      return answered(config, routed, recovered.body, meta, null, recovered.costMicro);
    }
  }
  const r: StepResult = await runStep(ctx, {
    toolId: e.toolId, attempt: 't1', rowIndex: row.rowIndex, rowId: row.rowId, parts,
    request: { ...parts, routed, maxCostUsd: e.maxCostPerRowUsd, stopAtFirst: route.stopAtFirst, fresh: e.fresh },
    missStatuses: e.toolSnapshot.missStatuses,
  });
  if (r.kind === 'answer') {
    if (r.oversize) {
      const cells = verdictCells('row_fail', "The answer was too big to read (over treg's 8 MB limit).");
      return { cells, stored: undefined, costMicro: r.costMicro };
    }
    return answered(config, routed, r.body, r.meta, r.sameAsRow, r.costMicro);
  }
  if (r.kind === 'row_skip' || r.kind === 'row_fail') {
    return { cells: verdictCells(r.kind, r.message), stored: undefined, costMicro: r.costMicro };
  }
  return null;
}

// freeOnly: only a row that costs nothing runs (a found answer to reuse, or
// inputs missing; a job already started, which is free to follow); any other
// is left ⏳ (a limit stopped the run, enrich-runner.ts). Returns whether the
// row's result was written, or 'waiting': its job (a tool that answers later)
// is still going and ctx.asyncDue says when to look again.
export async function processEnrichmentRow(
  ctx: RunCtx, run: HTTPRunRow, config: EnrichRunConfig, row: EnrichRow, columns: string[], generation: number,
  freeOnly = false, ring?: string,
): Promise<boolean | 'waiting'> {
  // A row its run's ring of waits fails calls nothing (services/run-input-gate.ts).
  const req = ring ? { cells: failedCells(ring) } : rowRequest(config, row, columns);
  const e = config.enrichment;
  let result: RowResult | null;
  let job: Exclude<AsyncRowOut, { waiting: number } | null> | null = null;
  if ('cells' in req) result = { cells: req.cells, stored: undefined, costMicro: 0 };
  else if (e.async) {
    // A job's results are never reused from another run: its stored answer holds only the first of them.
    const out = await asyncRow(ctx, run, config, row, req.built, freeOnly);
    if (out && 'waiting' in out) {
      ctx.asyncDue = Math.min(ctx.asyncDue ?? Infinity, out.waiting);
      return 'waiting';
    }
    job = out;
    result = out?.result ?? null;
  } else {
    result = reusedRow(ctx, config, req.built) ?? (freeOnly ? null : e.email
      ? await verifiedEmailRow(ctx, config, row, req.built) : await singleStep(ctx, config, row, req.built));
  }
  if (!result) return false;
  // A found answer this row's own calls bought may be reused by later runs.
  const how = {
    list: !!e.list, routed: e.kind === 'waterfall' || !!e.email, mapped: config.responseMapping.length > 0,
  };
  const reuseKey = 'built' in req && !e.async && !result.reused && !result.copied && reusableAnswer(result, how)
    ? reuseKeyOf(config, req.built) : null;
  const request = 'built' in req
    ? { toolId: e.toolId, method: req.built.method, path: req.built.path, query: req.built.query, body: req.built.body }
    : { toolId: e.toolId };
  const list = e.list;
  const jobId = job?.jobId;
  return writeEnrichmentResult({
    run, generation, rowIndex: row.rowIndex, cells: result.cells, stored: result.stored,
    mapping: config.responseMapping, costMicro: result.costMicro, request, reuseKey, reused: !!result.reused,
    stamp: row.stamp,
    ...(job?.staged ? { staged: { read: job.staged } } : {}),
    ...(jobId && job?.after ? {
      also: () => (job?.after === 'delivered' ? markDelivered(run.user_id, jobId) : keepForRerun(run.user_id, jobId)),
    } : {}),
    ...(jobId ? { costNow: () => jobRowCost(run.user_id, jobId, run.id) } : {}),
    ...(list && result.items && (result.items.length || result.answered)
      // An Open roles or Social research run saved before (resumed since) copies as one does now
      // (lib/list-day-copy.ts).
      ? { list: { items: result.items, rowId: row.rowId,
        copy: copyValues({ ...list, copy: listCopiesNow(e.toolId, list.keep, list.copy) }, row.data) } }
      : {}),
  });
}
