// Over 200 lines: a firing's whole path (its sheets, the shares of its ceiling, the firing before it, the sweep).
// Firing run schedules (run-schedule-store.ts): every RUN_SCHEDULE_SWEEP_MS the sweep takes the schedules due,
// moves each one's next_at on first (compare-and-set: one firing per time, even if two sweeps overlap), then fires it:
// for its sheet, or each live sheet of its table, one column run (services/column-run.ts) of its columns (or every
// run column the sheet has) on the rows it names, under its max_cost_usd, as the token or user that made it (so the
// token's spend cap, the daily enrichment limit, History and run webhooks are a column run's own). next_at comes
// from now, so a firing missed while Cubex was stopped fires once (every N hours keeps its own times). A table's
// max_cost_usd is for the whole firing: each sheet's column run gets what its estimate needs out of what is left.
// Fire now runs as the caller. What a firing couldn't start (no ceiling left for one row, the sheet busy or in the
// trash, a column gone, the token revoked) is kept as last_error; the schedule goes on. The firing before, if Cubex
// paused it (at its ceiling, a limit, a cap), is stopped first: each firing spends its own max_cost_usd. One paused by
// hand stays paused: that sheet is skipped, saying so, until it is resumed or stopped.
import { db } from '../lib/db';
import { RUN_SCHEDULE_SWEEP_MS } from '../lib/constants-setups';
import { currentActor, runAs, type Actor } from '../lib/actor';
import { micro } from '../lib/cost-ceiling';
import { getSheetColumns } from '../lib/sql-helpers';
import { sheetColumnKinds } from '../lib/column-types';
import { runColumns } from './column-run';
import { cancelStepRuns } from './setup-run-control';
import { loadSetupRun } from './setup-run-store';
import {
  loadSchedule, msOf, nextAtOf, scheduleView, sqlTime, type ScheduleRow, type ScheduleView,
} from './run-schedule-store';
import type { ColumnRunInput } from './column-run-input';
import type { RunFail } from './run-shared';

const RUN_KINDS = new Set(['ai-output', 'http-master', 'enrich-status', 'waterfall']);

// Every run column a sheet has (an AI, HTTP API, enrichment or waterfall run's main column), in its order.
export function sheetRunColumns(sheetId: string, userId: string): string[] {
  const kinds = sheetColumnKinds(sheetId, userId).types;
  return getSheetColumns(sheetId, userId, false).filter(c => RUN_KINDS.has(kinds[c] ?? ''));
}

// The live sheets a schedule fires on: its sheet, or its table's, none in the trash. A table's never takes a test's
// hidden copy (services/sheet-test-*.ts): what runs there is the person's to start.
function targetSheets(s: ScheduleRow): string[] {
  return s.sheet_id
    ? db.prepare(`SELECT s.id FROM sheets s JOIN tables t ON t.id = s.table_id WHERE s.id = ? AND s.user_id = ?
        AND s.trash_id IS NULL AND t.trash_id IS NULL`).pluck().all(s.sheet_id, s.user_id) as string[]
    : db.prepare(`SELECT s.id FROM sheets s JOIN tables t ON t.id = s.table_id WHERE t.id = ? AND t.user_id = ?
        AND s.trash_id IS NULL AND s.test_of IS NULL AND t.trash_id IS NULL ORDER BY s.position`)
      .pluck().all(s.table_id, s.user_id) as string[];
}

type Run = Omit<ColumnRunInput, 'estimateOnly' | 'maxCostUsd'>;
const SPENT = 'The firing\'s max_cost_usd went to the sheets before it.';
const NONE_OVER = 'It has a column with no known price, and the other sheets need all of the firing\'s max_cost_usd.';
// A sheet's share of a table firing's max_cost_usd: what max_cost_usd is checked against in its estimate (the high
// end, and one row's most for each AI column), out of what is left, and need, the micro-dollars it takes from what
// is left: just that, so a max_cost_usd equal to the sheets' estimates summed covers every sheet. One that needs
// more than is left takes what is left and pauses where it runs out (the sheets after it get nothing). One that
// needs nothing now runs under a millionth of a dollar (a ceiling is more than $0) and takes nothing. One with a column
// with no known price also gets an even part of what is over once every sheet's need is set aside (kept).
interface Kept { later: number; open: number }   // micro-dollars the sheets after it need; such sheets from it on
async function shareOf(s: ScheduleRow, sheetId: string, run: Run, left: number, secrets: boolean, kept: Kept)
  : Promise<{ usd: number; need: number } | { error: string }> {
  const est = await runColumns(s.user_id, sheetId, { ...run, estimateOnly: true, maxCostUsd: Math.max(left, 1e-6) },
    { hasSecretsScope: secrets });
  if ('fail' in est) return { error: est.message };
  if (!('estimate' in est.ok)) return { error: 'It couldn\'t be priced.' };
  const e = est.ok.estimate;
  const need = micro(e.high_usd) + micro(e.row_most_usd);
  if (e.over_ceiling) {
    return { error: left <= 0 && need > 0 ? SPENT
      : e.ceiling_problem ?? 'It could cost more than what is left of max_cost_usd.' };
  }
  if (need > micro(left)) return { usd: left, need: micro(left) };
  if (e.unpriced.length > 0) {
    const part = need + Math.max(0, Math.floor((micro(left) - need - kept.later) / Math.max(1, kept.open)));
    return part > 0 ? { usd: part / 1e6, need: part } : { error: NONE_OVER };
  }
  return { usd: Math.max(1, need) / 1e6, need };
}

// Each sheet's need in micro-dollars, and whether it has a column with no known price (nothing for one that can't run).
async function needsOf(s: ScheduleRow, sheets: Array<{ id: string; run: Run | null }>, secrets: boolean)
  : Promise<Array<{ need: number; open: boolean }>> {
  const out: Array<{ need: number; open: boolean }> = [];
  for (const { id, run } of sheets) {
    const est = run?.columns.length ? await runColumns(s.user_id, id,
      { ...run, estimateOnly: true, maxCostUsd: s.max_cost_usd }, { hasSecretsScope: secrets }) : null;
    const e = est && 'ok' in est && 'estimate' in est.ok ? est.ok.estimate : null;
    out.push(e && !e.over_ceiling ? { need: micro(e.high_usd) + micro(e.row_most_usd), open: e.unpriced.length > 0 }
      : { need: 0, open: false });
  }
  return out;
}

// One sheet of a firing: its column run, the most it may spend (a table's share of max_cost_usd), and said, which
// keeps why it couldn't start (named by its sheet on a table's).
export interface FiringTurn { sheetId: string; run: Run; max: number | null; said: (message: string) => void }

// The sheets a firing takes, as it takes them: each live sheet's columns (a table's: the named ones it has), and a
// table's max_cost_usd handed out in its sheet order. go starts (or, for an estimate, prices) one sheet's column run
// and answers whether it went; a table's share is spent only then. held: sheets whose run from the firing before was
// paused by hand (skipped, taking no share). errors: what couldn't start, and why.
export const PAUSED_BY_HAND = 'Its run from the firing before was paused by hand, so this firing skipped it: resume or '
  + 'stop that run (it is in last_run_ids) and the next firing runs here again.';
export async function eachFiringSheet(s: ScheduleRow, actor: Actor, secrets: boolean,
  go: (t: FiringTurn) => Promise<boolean>, held: ReadonlyMap<string, string> = new Map()): Promise<string[]> {
  const errors: string[] = [];
  const sheets = targetSheets(s);
  if (sheets.length === 0) return [`Its ${s.sheet_id ? 'sheet' : 'table'} is in the trash.`];
  const named = s.columns ? JSON.parse(s.columns) as string[] : null;
  const shared = sheets.length > 1 && s.max_cost_usd !== null;
  let left = s.max_cost_usd;
  let went = 0;
  // A table's schedule takes on each sheet the named columns it has; a sheet's runs what it names.
  const columnsOf = (sheetId: string): string[] => {
    const runnable = sheetRunColumns(sheetId, s.user_id);
    return named ? (s.table_id ? named.filter(c => runnable.includes(c)) : named) : runnable;
  };
  const runOf = (columns: string[]): Run => ({ columns, mode: s.rows, rowIds: null, where: null,
    allowUnpriced: s.allow_unpriced === 1, webhookId: null });
  // Only with columns of no known price let in: what each sheet needs, read before any share is handed out.
  const needs = shared && s.allow_unpriced === 1 ? await runAs(actor, () => needsOf(s, sheets.map(id => ({
    id, run: held.has(id) ? null : runOf(columnsOf(id)) })), secrets)) : null;
  for (const [at, sheetId] of sheets.entries()) {
    const columns = columnsOf(sheetId);
    if (columns.length === 0) {
      if (s.sheet_id) errors.push('The sheet has no run columns.');
      continue;
    }
    const said = (message: string) => errors.push(sheets.length > 1 ? `${sheetName(s, sheetId)}: ${message}` : message);
    if (held.has(sheetId)) { said(PAUSED_BY_HAND); continue; }
    const run = runOf(columns);
    let max = left;
    let need = 0;
    if (shared) {
      const share = await runAs(actor, () => shareOf(s, sheetId, run, left!, secrets, {
        later: needs ? needs.slice(at + 1).reduce((sum, n) => sum + n.need, 0) : 0,
        open: needs ? needs.slice(at).filter(n => n.open).length : 0,
      }));
      if ('error' in share) { said(share.error); continue; }
      max = share.usd;
      need = share.need;
    }
    if (!await go({ sheetId, run, max, said })) continue;
    went++;
    if (shared) left = (micro(left!) - need) / 1e6;
  }
  if (s.table_id && went === 0 && errors.length === 0) {
    errors.push(named ? 'No sheet of the table has these columns.' : 'No sheet of the table has a run column.');
  }
  return errors;
}

// The column runs of the firing before that are still paused. One Cubex paused itself (at its ceiling, a limit, a
// cap: it says why in error_message) is stopped (compare-and-set: one resumed meanwhile goes on), as control_run's
// cancel stops it, or it would hold its columns from every firing after it. One paused by hand (a person or an agent,
// with no message: a resume clears it) stays paused: returned by its sheet, which this firing skips.
export const STOPPED_BY_NEXT = 'The next firing of its schedule stopped it.';
async function settlePausedFirings(s: ScheduleRow): Promise<Map<string, string>> {
  const held = new Map<string, string>();
  const stop = db.prepare(`UPDATE setup_runs SET status = 'cancelled', error_message = ?, updated_at = datetime('now')
    WHERE id = ? AND user_id = ? AND status = 'paused' AND error_message IS NOT NULL`);
  for (const id of s.last_run_ids ? JSON.parse(s.last_run_ids) as string[] : []) {
    if (stop.run(STOPPED_BY_NEXT, id, s.user_id).changes === 0) {
      const r = loadSetupRun(id);
      if (r && r.user_id === s.user_id && r.status === 'paused') held.set(r.sheet_id, id);
      continue;
    }
    try { await cancelStepRuns(loadSetupRun(id)!); } catch (err) {
      console.error(`Column run ${id} of schedule ${s.id} couldn't stop all its runs:`, err);
    }
  }
  return held;
}

// One firing: the column runs it started (and those from before it left paused by hand, so the next firing still
// knows them), and what it couldn't start. by: fire now's caller, else whoever the schedule fires as (a token gone or
// revoked since stops it).
type By = { actor: Actor; secrets: boolean };
async function fire(s: ScheduleRow, by?: By): Promise<{ runIds: string[]; errors: string[] }> {
  const runIds: string[] = [];
  if (!by && s.access_token_id === null && s.via !== 'app') {
    return { runIds, errors: ['The access token that made it is gone.'] };
  }
  const revoked = !by && s.access_token_id && db.prepare(`SELECT revoked_at FROM access_tokens WHERE id = ?
    AND user_id = ?`).pluck().get(s.access_token_id, s.user_id);
  if (revoked) {
    return { runIds, errors: ['The access token that made it was revoked.'] };
  }
  const actor: Actor = by?.actor ?? { via: 'cubex', tokenName: s.token_name, tokenId: s.access_token_id };
  const secrets = by ? by.secrets : s.allow_secrets === 1;
  const held = await settlePausedFirings(s);
  runIds.push(...held.values());
  const errors = await eachFiringSheet(s, actor, secrets, async ({ sheetId, run, max, said }) => {
    const out = await runAs(actor, () => runColumns(s.user_id, sheetId,
      { ...run, estimateOnly: false, maxCostUsd: max }, { hasSecretsScope: secrets }));
    if ('fail' in out) said((out as RunFail).message);
    else if ('setup_run' in out.ok) {
      runIds.push(out.ok.setup_run.id);
      return true;
    }
    return false;
  }, held);
  return { runIds, errors };
}
const sheetName = (s: ScheduleRow, id: string) =>
  db.prepare('SELECT name FROM sheets WHERE id = ? AND user_id = ?').pluck().get(id, s.user_id) as string;

// The next time after a firing at `now`: from now, so missed times fire once; every N hours goes on from the time it
// was due (no drift by the sweep's lateness), skipping the times missed.
function nextAfter(s: ScheduleRow, now: number): string {
  if (s.cadence !== 'hours') return nextAtOf(s, now);
  const step = s.every_hours! * 3_600_000;
  let at = msOf(s.next_at) + step;
  if (at <= now) at += Math.ceil((now - at + 1) / step) * step;
  return sqlTime(at);
}

// Takes the firing (moves next_at on from now) unless another sweep did; then fires and keeps what happened.
async function claimAndFire(s: ScheduleRow, now: number, by?: By): Promise<void> {
  if (!by) {
    const taken = db.prepare(`UPDATE run_schedules SET next_at = ? WHERE id = ? AND next_at = ? AND paused = 0`)
      .run(nextAfter(s, now), s.id, s.next_at).changes > 0;
    if (!taken) return;
  }
  let result: { runIds: string[]; errors: string[] };
  try { result = await fire(s, by); } catch (err) {
    console.error(`Run schedule ${s.id} couldn't fire:`, err);
    result = { runIds: [], errors: ['It couldn\'t start: Cubex hit an error. It fires again next time.'] };
  }
  db.prepare(`UPDATE run_schedules SET last_fired_at = ?, last_run_ids = ?, last_error = ?, updated_at = datetime('now')
    WHERE id = ?`).run(sqlTime(now), JSON.stringify(result.runIds),
    result.errors.length ? result.errors.join(' ') : null, s.id);
}

let sweeping = false;
export async function sweepRunSchedules(now = Date.now()): Promise<number> {
  if (sweeping) return 0;
  sweeping = true;
  try {
    const due = db.prepare(`SELECT * FROM run_schedules WHERE paused = 0 AND next_at <= ? ORDER BY next_at LIMIT 50`)
      .all(sqlTime(now)) as ScheduleRow[];
    for (const s of due) await claimAndFire(s, now);
    return due.length;
  } finally { sweeping = false; }
}

// "Fire now" (fire_now): once, at once, as the caller (its spend cap, its saved keys); its next time stays as it was.
export async function fireScheduleNow(userId: string, id: string, caller: { hasSecretsScope: boolean })
  : Promise<{ ok: ScheduleView } | RunFail> {
  const s = loadSchedule(userId, id);
  if (!s) return { fail: 'not_found', message: 'Schedule not found' };
  await claimAndFire(s, Date.now(), { actor: currentActor(), secrets: caller.hasSecretsScope });
  return { ok: scheduleView(loadSchedule(userId, id)!) };
}

let timer: ReturnType<typeof setInterval> | null = null;
export function startRunScheduleLoop(): void {
  if (timer) return;
  timer = setInterval(() => { void sweepRunSchedules(); }, RUN_SCHEDULE_SWEEP_MS);
  timer.unref?.();
}
