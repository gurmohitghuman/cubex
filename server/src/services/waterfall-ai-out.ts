// A waterfall's AI calls while they are out, and those that never came back
// (migration 081). Before an AI step's call goes out, its most (the step's
// price for one call, services/waterfall-ai-price.ts) is marked on the
// worker's hold; once it settles the mark goes, and a call that may be billed
// with no cost Cubex saw (services/ai-row-outcome.ts callMayBeBilled) adds its
// most to the run's cut-off total. That total counts as spent for the rest of
// the run, unless its limit is only the default one (limitDefaulted: rows x a
// row's most, nobody's own limit). A restart cuts every call out off: boot
// moves the marks to the totals (lib/ai-cut-off.ts). No write here throws: the
// row goes on, and what a write couldn't save is kept in memory, counted by
// this worker all the same, and written with the next one or as the run ends.
import { db } from '../lib/db';
import { redactError } from '../lib/redact';

type Run = { id: string; user_id: string };
const unsaved = new Map<string, { out: number; cut: number }>();
const keyOf = (runId: string, generation: number) => `${runId}:${generation}`;

// Whether the mark was written (one that wasn't is not taken off again).
export function aiCallOut(run: Run, generation: number, micro: number): boolean {
  if (micro <= 0) return false;
  try {
    return db.prepare(`UPDATE enrich_holds SET ai_out_micro = ai_out_micro + ?
      WHERE run_id = ? AND worker_generation = ?`).run(micro, run.id, generation).changes > 0;
  } catch (error) {
    console.error(`Waterfall run ${run.id}: marking an AI call out failed:`, redactError(error));
    return false;
  }
}

// marked: what aiCallOut marked; cutOff: what now counts as spent (0: the call answered, or was never billed).
export function aiCallSettled(run: Run, generation: number, marked: number, cutOff: number): void {
  if (marked <= 0 && cutOff <= 0) return;
  const key = keyOf(run.id, generation);
  const u = unsaved.get(key) ?? { out: 0, cut: 0 };
  unsaved.set(key, { out: u.out + marked, cut: u.cut + cutOff });
  saveAiCalls(run, generation);
}

// Writes what is kept for this worker. Also called as the run's loop ends, before its hold is dropped.
export function saveAiCalls(run: Run, generation: number): void {
  const key = keyOf(run.id, generation), u = unsaved.get(key);
  if (!u) return;
  try {
    db.transaction(() => {
      db.prepare(`UPDATE enrich_holds SET ai_out_micro = MAX(0, ai_out_micro - ?)
        WHERE run_id = ? AND worker_generation = ?`).run(u.out, run.id, generation);
      if (u.cut > 0) {
        db.prepare('UPDATE http_runs SET ai_cut_off_micro = ai_cut_off_micro + ? WHERE id = ? AND user_id = ?')
          .run(u.cut, run.id, run.user_id);
      }
    }).immediate();
    unsaved.delete(key);
  } catch (error) {
    console.error(`Waterfall run ${run.id}: settling an AI call failed:`, redactError(error));
  }
}

// What a waterfall run spent: treg's charges (the ledger's counter), its AI
// steps' (OpenRouter's charge plus the user's own provider key's, as an AI
// run's limit counts them) and the most of its calls cut off (generation: with
// what this worker couldn't write yet).
export function waterfallSpend(runId: string, userId: string, generation?: number)
  : { billedUsd: number; cutOffUsd: number } {
  const r = db.prepare(`SELECT spent_micro / 1e6 + ai_cost_usd + ai_provider_cost_usd AS billed,
      ai_cut_off_micro AS cut FROM http_runs WHERE id = ? AND user_id = ?`)
    .get(runId, userId) as { billed: number; cut: number } | undefined;
  const mine = generation === undefined ? 0 : unsaved.get(keyOf(runId, generation))?.cut ?? 0;
  return { billedUsd: r?.billed ?? 0, cutOffUsd: ((r?.cut ?? 0) + mine) / 1e6 };
}

// The least run limit a waterfall can go on with: what it spent, its cut-off calls and one row at its most.
export function waterfallLeastUsd(runId: string, userId: string, rowMostUsd: number): number {
  const { billedUsd, cutOffUsd } = waterfallSpend(runId, userId);
  return Math.ceil((billedUsd + cutOffUsd + Math.max(rowMostUsd, 1e-6)) * 1e6 - 1e-6) / 1e6;
}
