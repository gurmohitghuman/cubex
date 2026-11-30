// The heavy half of starting an AI or HTTP run, shared by every start and
// rerun path. The run row is inserted first, marked placeholder_work='seeding'
// (migration 004), and the start answers its caller right away (a long
// operation answers early and is tracked by its status: Google AIP-151,
// Microsoft REST guidelines). The '⏳ Processing...' placeholder then goes into
// every target row in slices (lib/placeholder-cells.ts) and only then is the
// run queued; get_run / the run pill show it as pending meanwhile. A restart in
// between fails the run (lib/orphan-runs.ts) instead of resuming one whose
// worker would skip the rows not yet seeded. The sheet stays busy
// (lib/sheet-busy.ts) until the run is queued, so no sort, import or column
// rewrite moves the rows meanwhile.
import { db } from '../lib/db';
import { continueInBackground, sheetGone, withLiveSheetBusy } from '../lib/sheet-busy';
import { seedProcessingPlaceholders } from '../lib/placeholder-cells';
import { seedPlaceholdersByRule, type RuleSeed } from '../lib/placeholder-rule-seed';
import { clearRunPlaceholders, type RunKind } from '../lib/run-placeholders';
import { dropRunSpans, kickSpanReaders } from '../lib/derived-spans';
import { redactSecrets } from '../lib/redact';
import { updateUnderway, UPDATING_MESSAGE } from '../lib/self-update-lock';
import type { RunFail } from './run-shared';

const TABLE: Record<RunKind, string> = { ai: 'ai_runs', http: 'http_runs' };

// Runs a start as the sheet's one heavy operation, or fails with the reason
// the sheet is busy. A start checks its sheet, then may wait (the model list,
// a search plan, treg's prices, auto-run's pick) before it gets here: a sheet
// deleted meanwhile, alone or with its table, takes no run (withLiveSheetBusy).
export async function asRunStart<T extends object>(
  sheetId: string, userId: string, work: () => Promise<T>,
): Promise<T | RunFail> {
  // An update from Settings stops Cubex in a moment: a run started now would be cut short (auto-run tries again).
  if (updateUnderway()) return { fail: 'conflict', message: UPDATING_MESSAGE };
  const outcome = await withLiveSheetBusy(sheetId, userId, 'starting a run', work);
  if (sheetGone(outcome)) return { fail: 'not_found', message: 'Sheet not found' };
  return 'busy' in outcome && typeof outcome.busy === 'string'
    ? { fail: 'conflict', message: outcome.busy }
    : outcome as T;
}

// How many rows the sheet has and its last row_index, from the index alone.
export function sheetRowSpan(sheetId: string, userId: string): { count: number; lastRow: number } {
  const r = db.prepare('SELECT COUNT(*) AS n, MAX(row_index) AS last FROM rows WHERE sheet_id = ? AND user_id = ?')
    .get(sheetId, userId) as { n: number; last: number | null };
  return { count: r.n, lastRow: r.last ?? -1 };
}

// Seed, then queue, after the start has answered. Call inside asRunStart,
// right after the transaction that inserted the run with
// placeholder_work='seeding'. `queued` runs once the run is queued (not when
// it was cancelled while starting; its cancel clears the cells). If seeding or
// queueing throws, the run is failed with the reason and its cells cleared.
// With an "Only run if" rule, rows that fail it are marked instead
// (lib/placeholder-rule-seed.ts) and come off the run's total_rows.
export function seedThenEnqueue(args: {
  kind: RunKind; runId: string; sheetId: string; userId: string; columns: string[];
  targets: number[] | null; lastRow: number; skip?: Set<number>; rule?: RuleSeed | null;
  enqueue: () => Promise<void>; queued?: () => void;
}): void {
  continueInBackground(args.sheetId, 'starting a run', () => seedAndEnqueue(args));
}

async function seedAndEnqueue(args: Parameters<typeof seedThenEnqueue>[0]): Promise<void> {
  const table = TABLE[args.kind];
  const live = (): boolean => {
    const r = db.prepare(`SELECT status, placeholder_work FROM ${table} WHERE id = ?`).get(args.runId) as
      { status: string; placeholder_work: string | null } | undefined;
    return r?.status === 'pending' && r.placeholder_work === 'seeding';
  };
  const giveUp = async (error: unknown): Promise<never> => {
    const reason = error instanceof Error ? error.message : String(error);
    db.transaction(() => {
      const r = db.prepare(
        `UPDATE ${table} SET status = 'failed', error_message = ?, placeholder_work = 'clearing',
           updated_at = datetime('now')
         WHERE id = ? AND status = 'pending'`,
      ).run(redactSecrets(`The run could not start: ${reason}`).slice(0, 500), args.runId);
      if (r.changes > 0) dropRunSpans(args.sheetId, { kind: args.kind, id: args.runId });
    }).immediate();
    await clearRunPlaceholders(args.kind, args.runId);
    throw error;
  };

  let notMet = 0;
  const run = { kind: args.kind, id: args.runId };
  try {
    if (args.rule) {
      const done = await seedPlaceholdersByRule({ ...args, run, rule: args.rule, live });
      if (!done) return;
      notMet = done.notMet;
    } else if (!await seedProcessingPlaceholders({ ...args, run, live })) {
      return;
    }
  } catch (error) {
    return giveUp(error);
  }

  // Fully seeded: drop the mark in the same tick as this check, so from here a
  // restart resumes the run like any other pending one. Open grids reload to
  // show the placeholders.
  const ready = db.transaction(() => {
    const r = db.prepare(
      `UPDATE ${table} SET placeholder_work = NULL, total_rows = MAX(0, total_rows - ?),
         condition_skipped_rows = CASE WHEN ? THEN ? ELSE condition_skipped_rows END
       WHERE id = ? AND status = 'pending' AND placeholder_work = 'seeding'`,
    ).run(notMet, args.rule ? 1 : 0, notMet, args.runId);
    db.prepare('UPDATE sheets SET data_version = data_version + 1 WHERE id = ? AND user_id = ?').run(args.sheetId, args.userId);
    return r.changes > 0;
  }).immediate();
  if (!ready) return;
  kickSpanReaders(args.sheetId);
  // Queueing doesn't need the rows to hold still, so the sheet is released now.
  args.enqueue().then(
    () => args.queued?.(),
    error => giveUp(error).catch(err => console.error(`Queueing ${args.kind} run ${args.runId} failed:`, err)),
  );
}
