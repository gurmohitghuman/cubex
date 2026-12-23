// AI calls whose worker is gone before they answered: they may still be billed
// and their rows are sent again, so their most counts as spent for the rest of
// the run, as a call cut off at its deadline does. Boot counts every run's (no
// worker survives a restart: lib/orphan-runs.ts), the stalled sweep one run's
// (services/stalled-runs.ts). Call inside the transaction that moves the run
// on; an amount is moved, never copied, so nothing is counted twice.
import { db } from './db';

// An AI run holds a row's most only while its call is out (services/ai-spend-gate.ts).
export function countAiHoldsAsSpent(runId: string | null = null): void {
  db.prepare(`UPDATE ai_runs SET spend_cut_off_micro = spend_cut_off_micro
      + (SELECT IFNULL(SUM(h.hold_micro), 0) FROM ai_run_holds h
        WHERE h.run_id = ai_runs.id AND h.user_id = ai_runs.user_id)
    WHERE id IN (SELECT run_id FROM ai_run_holds WHERE ? IS NULL OR run_id = ?)`).run(runId, runId);
  db.prepare('DELETE FROM ai_run_holds WHERE ? IS NULL OR run_id = ?').run(runId, runId);
}

// A waterfall holds a whole row's most, so only the calls marked out count
// (enrich_holds.ai_out_micro, services/waterfall-ai-out.ts). treg's part never
// does: the row's next call replays the paid answer (Idempotency-Key).
export function countWaterfallCallsAsSpent(): void {
  db.prepare(`UPDATE http_runs SET ai_cut_off_micro = ai_cut_off_micro
      + (SELECT IFNULL(SUM(h.ai_out_micro), 0) FROM enrich_holds h
        WHERE h.run_id = http_runs.id AND h.user_id = http_runs.user_id)
    WHERE id IN (SELECT run_id FROM enrich_holds WHERE ai_out_micro > 0)`).run();
  db.prepare('DELETE FROM enrich_holds').run();
}
