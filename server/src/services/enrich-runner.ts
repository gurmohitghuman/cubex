// Over 200 lines: the rolling row loop with its holds and limits, which only hold together.
// The row loop of an enrichment run, called by processHTTPRun once it has
// claimed a run whose config carries an `enrichment` block. Like the HTTP
// loop it follows the ⏳ rows a page at a time, keeping up to its concurrency
// out at once; before starting rows it sizes them to what the run's spend
// limit and today's limit still allow (each row can cost up to the per-row
// cap, and what rows still out hold counts as spent), holds that room
// (services/enrich-holds.ts) and pauses
// when spending alone leaves no room for one more row (it waits when only
// holds are in the way). A run with no per-row cap stops at a limit only
// once what treg really billed reaches it. A row that hits a run-level stop
// (treg refused the key or the balance, treg can't be reached) halts the rest
// and pauses the run with the reason; rows stay ⏳. A row that costs nothing
// (a found answer to reuse, an input missing) still runs when a limit stops the rest.
// An auto-run run cancels itself at those stops instead (services/autorun-stop.ts).
import { db } from '../lib/db';
import { SIDEQUEST_POLL_MS } from '../lib/constants';
import { runRows, countRunRows, type RunRow } from '../lib/run-rows';
import { limitReached, rowsThatFit, UNCAPPED_BILLED_NOTE } from '../lib/enrich-estimate';
import type { PauseReason } from '../lib/enrich-errors';
import { enrichConcurrency, enrichRateLimitRetries, type EnrichRunConfig } from '../lib/enrich-run-config';
import { getSheetColumns } from '../lib/sql-helpers';
import { redactError, redactSecrets } from '../lib/redact';
import { getDailyLimitMicro, getTregToken, spentTodayMicro } from './treg-key';
import { runSpentMicro } from './enrich-ledger';
import { getReuseDays } from './enrich-reuse';
import { dropHold, heldMicro, releaseRow, setRunHold } from './enrich-holds';
import { processEnrichmentRow } from './enrich-row';
import { followJobRows, jobRows } from './enrich-async-rows';
import { hasUnfinishedRow } from '../lib/run-placeholders';
import { requestInputGate } from './run-input-gate';
import { GatedRows } from './run-gated-rows';
import type { RunParked } from '../lib/run-park';
import { clearCooldowns } from './enrich-providers';
import { shouldStopHttpRun } from './run-row-write';
import { stopAutorunRun } from './autorun-stop';
import { tokenRowsThatFit } from './token-spend';
import { destFullMessage, destRoom } from './enrich-list-room';
import type { RunCtx } from './enrich-step';
import type { HTTPRunRow } from './http-runner-status';
import { requestRunStamper } from '../lib/run-inputs/stampers';

const STOP_POLL_MS = 1000;
// Stops a row that costs nothing (a found answer to reuse, an input missing) still runs past.
const FREE_THROUGH = new Set<PauseReason>(['daily_limit', 'spend_limit', 'token_cap']);
const NO_KEY = 'No treg key. Add one in Settings, then Resume.';
const money = (usd: number) => `$${usd >= 0.01 || usd === 0 ? usd.toFixed(2) : usd.toFixed(4)}`;

// CAS on (running, our generation): a user's pause, cancel or resume wins.
// Redacted: the message can carry treg's own detail text (lib/enrich-errors.ts).
export function pauseEnrichmentRun(runId: string, generation: number, reason: PauseReason, message: string): void {
  db.prepare(`
    UPDATE http_runs SET status = 'paused', pause_reason = ?, error_message = ?, updated_at = datetime('now')
    WHERE id = ? AND status = 'running' AND worker_generation = ?
  `).run(reason, redactSecrets(message).slice(0, 500), runId, generation);
}

type Allowed = { n: number; rowMicro: number } | { reason: PauseReason; message: string } | { wait: true };

// How many more rows may start now (at most `free`; `out` of this run's are
// still out), or why none can. One IMMEDIATE transaction reads spent + held and
// adds to the hold, so rows sized at once in other workers can't count the
// same room twice. Room that only holds fill is waited for (their calls settle and give
// back what they didn't spend), not paused on. A run with no per-row cap
// (null: the team's own provider key should bill it) or a $0 cap holds
// nothing; the null one still stops once what treg really billed reaches a
// limit (lib/enrich-estimate.ts limitReached). The run's access token's spend
// cap counts the same way, with what the token's other runs spent and hold.
function holdRows(run: HTTPRunRow, config: EnrichRunConfig, generation: number, free: number, out: number): Allowed {
  const e = config.enrichment;
  const cap = e.maxCostPerRowUsd ?? 0;
  const rowMicro = Math.max(0, Math.round(cap * 1e6));
  // Said in the pause: the run has no per-row cap, so what treg charged stopped it.
  const billed = e.maxCostPerRowUsd === null ? ` ${UNCAPPED_BILLED_NOTE}` : '';
  return db.transaction((): Allowed => {
    // This worker's hold is exactly its rows still out: a release that failed
    // is corrected here instead of shrinking the room until the run ends.
    setRunHold(run.id, run.user_id, generation, out * rowMicro);
    const spent = runSpentMicro(run.id, run.user_id) / 1e6;
    if (limitReached(e.spendLimitUsd, spent, e.maxCostPerRowUsd)) {
      return {
        reason: 'spend_limit',
        message: `The run reached its ${money(e.spendLimitUsd ?? 0)} spend limit (${money(spent)} spent).${billed}`,
      };
    }
    // This worker's rows still out hold some of it, and maybe an earlier worker's (paused and resumed).
    const byRun = rowsThatFit(e.spendLimitUsd, spent + heldMicro(run.user_id, run.id) / 1e6, cap);
    const limit = getDailyLimitMicro(run.user_id);
    const today = limit === null ? 0 : spentTodayMicro(run.user_id) / 1e6;
    if (limit !== null && limitReached(limit / 1e6, today, e.maxCostPerRowUsd)) {
      const spentToday = billed ? ` (${money(today)} spent today)` : '';
      return {
        reason: 'daily_limit',
        message: `Today's ${money(limit / 1e6)} enrichment limit is reached${spentToday}.`
          + ` It resets at midnight UTC.${billed}`,
      };
    }
    const byDay = limit === null ? Infinity : rowsThatFit(limit / 1e6, today + heldMicro(run.user_id) / 1e6, cap);
    const byToken = tokenRowsThatFit(run.user_id, run.access_token_id, e.maxCostPerRowUsd);
    if ('reason' in byToken) return byToken;
    if (byRun < 1 || byDay < 1 || byToken.rows < 1) return { wait: true };
    // A list job stops before buying results its destination has no room for,
    // and buys at most the rows whose results fit.
    const dest = e.list ? destRoom(e.list.destSheetId, run.user_id, (out + free) * e.list.maxItems) : null;
    if (dest && dest.room < 1) return { reason: 'dest_full', message: destFullMessage(dest.name) };
    // Results of this run's rows still out aren't waiting for room yet: they count too.
    const byRoom = dest && e.list ? Math.max(1, Math.floor(dest.room / e.list.maxItems)) - out : Infinity;
    if (byRoom < 1) return { wait: true };
    const n = Math.min(free, byRun, byDay, byToken.rows, byRoom);
    setRunHold(run.id, run.user_id, generation, (out + n) * rowMicro);
    return { n, rowMicro };
  }).immediate();
}

export async function processEnrichmentRun(
  run: HTTPRunRow, config: EnrichRunConfig, generation: number, targets: number[] | null,
): Promise<RunParked | void> {
  const wake = new AbortController();
  const ctx: RunCtx = {
    runId: run.id, userId: run.user_id, sheetId: run.sheet_id, statusColumn: run.master_column_name, token: '',
    autorunId: run.autorun_id ?? null,
    signal: wake.signal, stopped: () => shouldStopHttpRun(run.id, generation),
    halt: null, onHalt: () => wake.abort(), unreachableStreak: 0, sameLookup: new Map(), cooldown: new Map(),
    providerNames: config.enrichment.providerNames,
    // "Always call again" (and "Rerun this row") call every row, never reusing an earlier answer.
    reuseDays: config.enrichment.fresh || config.enrichment.noReuse ? 0 : getReuseDays(run.user_id),
    rateLimitRetries: enrichRateLimitRetries(config.enrichment.rateLimitRetries),
  };
  const concurrency = enrichConcurrency(config);
  clearCooldowns(run.id, run.user_id);
  const masterCol = run.master_column_name;
  const remaining = countRunRows(run.sheet_id, run.user_id, masterCol, targets);
  let completed = masterCol ? Math.max(0, (run.total_rows || remaining) - remaining) : 0;
  const progress = db.prepare("UPDATE http_runs SET processed_rows = ?, updated_at = datetime('now') WHERE id = ?");
  // Each row carries a stamp of the inputs it is sent with (lib/run-inputs).
  const source = runRows(run.sheet_id, run.user_id, masterCol, targets, requestRunStamper(run, config))
    [Symbol.asyncIterator]();
  const stop = (reason: PauseReason, message: string): Promise<void> | void => (run.autorun_id
    ? stopAutorunRun(run, generation, reason, message, targets)
    : pauseEnrichmentRun(run.id, generation, reason, message));

  // Rolling: a row starts as soon as one settles, up to `concurrency` at once
  // (batches that waited for their slowest row ran a 5-second waterfall at
  // about one row a second). Calls in flight always finish, so their cost and
  // call id reach the ledger (treg bills them anyway); a stopped run then drops
  // their writes and a resume recovers or replays them for free. Only waits
  // between retries end early. Each row gives its hold back once it settles.
  const out = new Set<Promise<void>>();
  // One waiter for "a row settled", resolved by the next row to settle. A race
  // over every row still out adds a reaction to each of them per wait, and
  // those pile up on a slow row while fast ones (reused answers) stream past.
  let slotFreed: (() => void) | null = null;
  const rowSettled = () => new Promise<void>(resolve => { slotFreed = resolve; });
  // A row a limit stopped that costs nothing runs anyway, with no hold (it calls nothing).
  // A row whose job (a tool that answers later) is still going counts as handled, not done.
  const freeRow = async (row: RunRow): Promise<boolean | 'no_key'> => {
    // Following a started job asks treg (free): the key is read here too, as a row that calls reads it.
    if (config.enrichment.async) ctx.token = getTregToken(run.user_id) ?? '';
    if (config.enrichment.async && !ctx.token) return 'no_key';
    const columns = getSheetColumns(run.sheet_id, run.user_id, false);
    const written = await processEnrichmentRow(ctx, run, config, row, columns, generation, true)
      .catch(error => { console.error(`Enrichment run ${run.id} row error:`, redactError(error)); return false; });
    if (written === true && !ctx.halt && !ctx.stopped()) progress.run(++completed, run.id);
    return written !== false;
  };
  // A limit that stops new jobs from starting while started ones are still followed (enrich-async-step.ts).
  let limited: { reason: PauseReason; message: string } | null = null;
  let ended: { reason: PauseReason; message: string } | null = null;
  const poll = setInterval(() => { if (ctx.stopped()) wake.abort(); }, STOP_POLL_MS);
  // A row waits before it is sized and its money held while a column its inputs read is held by another run;
  // a halt or a stop ends the wait at once (run-input-gate.ts, run-gated-rows.ts).
  const gate = requestInputGate(run, config, () => !!ctx.halt || ctx.stopped());
  const rows = new GatedRows(source, gate);
  const start = (row: RunRow, rowMicro: number, columns: string[], ring?: string): void => {
    // A row that threw keeps its ⏳ and no result, so the finalize fails the
    // run with "Some rows could not be processed" (a rerun retries them).
    let waiting = false;
    const done: Promise<void> = processEnrichmentRow(ctx, run, config, row, columns, generation, false, ring)
      .then(r => { waiting = r === 'waiting'; }, error => {
        console.error(`Enrichment run ${run.id} row error:`, redactError(error));
      })
      .finally(() => {
        releaseRow(run.id, generation, rowMicro);
        out.delete(done);
        const freed = slotFreed;
        slotFreed = null;
        freed?.();
        // Never rejects: nothing may be waiting on this row yet (a worker
        // thread dies on an unhandled rejection); a missed count is fixed
        // by the next one, and a resume recounts.
        try {
          if (!waiting && !ctx.halt && !ctx.stopped()) progress.run(++completed, run.id);
        } catch (error) { console.error(`Enrichment run ${run.id} progress error:`, redactError(error)); }
      });
    out.add(done);
  };
  try {
    rows: for (;;) {
      if (ctx.stopped() || ctx.halt) break;
      if (out.size >= concurrency) { await rowSettled(); continue; }
      // Limits are checked only when a row is waiting: a run whose last row
      // just spent the rest of its limit is done, not paused.
      const first = await rows.next({ signal: wake.signal });
      if (!('row' in first)) break;
      // A row its run's ring of waits fails costs nothing and holds nothing.
      if (first.ring) { start(first.row, 0, [], first.ring); continue; }
      let allowed = holdRows(run, config, generation, concurrency - out.size, out.size);
      while ('wait' in allowed) {
        // This run's own rows still out hold some of the room: one settling gives it back.
        await (out.size > 0 ? rowSettled() : new Promise(resolve => setTimeout(resolve, STOP_POLL_MS)));
        if (ctx.stopped() || ctx.halt) break rows;
        allowed = holdRows(run, config, generation, concurrency - out.size, out.size);
      }
      if ('reason' in allowed) {
        // Jobs already started are still followed (free); a row that would start one waits for the limit. From
        // here on only rows with a job are visited (below), not every ⏳ row of the sheet.
        if (config.enrichment.async && FREE_THROUGH.has(allowed.reason)) { limited = allowed; break; }
        const free = FREE_THROUGH.has(allowed.reason) ? await freeRow(first.row) : false;
        if (free === true) continue;
        ended = allowed;
        break;
      }
      const { n, rowMicro } = allowed;
      // The key is read before rows start: one removed in Settings pauses the run.
      const key = getTregToken(run.user_id);
      if (!key) {
        releaseRow(run.id, generation, n * rowMicro);
        ended = { reason: 'no_key', message: NO_KEY };
        break;
      }
      ctx.token = key;
      // The batch's further rows: only ones that can go at once (one that must wait is kept for the next round).
      const batch: RunRow[] = [first.row];
      while (batch.length < n) {
        const next = await rows.now();
        if (!next) break;
        batch.push(next);
      }
      if (batch.length < n) releaseRow(run.id, generation, (n - batch.length) * rowMicro);
      const columns = getSheetColumns(run.sheet_id, run.user_id, false);
      for (const row of batch) start(row, rowMicro, columns);
    }
    if (limited) {
      // Rows still out finish first: a row is never followed twice at once. A free call that reports a cost from
      // here on pauses the run at this limit (enrich-async-poll.ts).
      await Promise.allSettled([...out]);
      ctx.atLimit = limited;
      const noKey = await followJobRows(jobRows(run, config, targets), concurrency,
        async row => await freeRow(row) === 'no_key', () => ctx.stopped() || !!ctx.halt);
      if (noKey) ended = { reason: 'no_key', message: NO_KEY };
    }
  } finally {
    await Promise.allSettled([...out]);
    clearInterval(poll);
    dropHold(run.id, generation);
  }
  if (ctx.halt) {
    if (ctx.halt.reason === 'fail_run') throw new Error(ctx.halt.message);
    await stop(ctx.halt.reason, ctx.halt.message);
    return;
  }
  if (ctx.stopped()) return;
  // A limit pauses the run once no started job is left to follow, and only while a row is left to start one: a
  // run whose last jobs just ended is done (the limit stopped only the re-hold of rows that already had a job).
  // Settled charges below their holds may have made room meanwhile: then the run goes on after a short park.
  if (!ended && limited && ctx.asyncDue === undefined && masterCol && hasUnfinishedRow({
    resultsTable: 'http_results', runId: run.id, sheetId: run.sheet_id, userId: run.user_id,
    placeholderColumn: masterCol, targetRows: targets ?? undefined,
  })) {
    const now = holdRows(run, config, generation, 1, 0);
    dropHold(run.id, generation);
    if ('reason' in now) ended = now;
    else return { parkMs: 3 * SIDEQUEST_POLL_MS };
  }
  if (ended) { await stop(ended.reason, ended.message); return; }
  // Its rows wait for a run that can't go on in a job slot, or for jobs that answer later: the run parks
  // (lib/run-park.ts) until the soonest is due a look.
  const due = ctx.asyncDue === undefined ? null : Math.max(ctx.asyncDue - Date.now(), 3 * SIDEQUEST_POLL_MS);
  if (gate.parked !== null || due !== null) return { parkMs: Math.min(gate.parked ?? Infinity, due ?? Infinity) };
}
