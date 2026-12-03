// A job's results file, journaled in parts (enrichment_list_items, one row per ENRICH_ASYNC_PART_ROWS results) as
// it streams in, each naming its job (async_job_id) and the read that staged it (async_read, migration 078). Parts
// wait as 'staged', which the drain never takes; the row's result transaction releases that read's parts at once
// (services/enrich-row-write.ts), so a stop or a restart mid-file leaves nothing half added: the read's parts are
// dropped and the file is read again (the job is kept, so nothing is charged twice). Two reads of one job can run
// at once (a worker still reading while its run resumes in another, or a rerun right after a cancel): each drops
// and releases only its own parts, never the other's. Parts no read will release (a worker that died) are pruned by
// the settle sweep (enrich-async-sweep.ts). Each part adds its rows without replacing the other parts'
// (services/enrich-list-add.ts), and says the file's whole count (part_total) once released.
import { v4 as uuidv4 } from 'uuid';
import { db } from '../lib/db';
import type { HTTPRunRow } from './http-runner-status';
import type { AsyncJob } from './enrich-async-jobs';

const STAGED = 'staged';

// A new read of a job's file: the token its parts are staged under.
export const newRead = (): string => uuidv4();

// This read's parts, dropped when the file can't be read to its end or added.
export function dropStaged(userId: string, read: string): void {
  db.prepare(`DELETE FROM enrichment_list_items WHERE async_read = ? AND status = 'pending' AND wait_reason = ?
    AND user_id = ?`).run(read, STAGED, userId);
}

// One part, or false when the run's destination is gone (the row then fails: nowhere to add them).
export function stagePart(
  run: HTTPRunRow, job: AsyncJob, read: string, items: unknown[], copy: Record<string, string>,
): boolean {
  const dest = db.prepare('SELECT dest_sheet_id FROM http_runs WHERE id = ? AND user_id = ?').pluck()
    .get(run.id, run.user_id) as string | null | undefined;
  if (!dest) return false;
  db.prepare(`INSERT INTO enrichment_list_items (id, user_id, run_id, source_sheet_id, source_row_id,
      dest_sheet_id, items_json, item_count, status, wait_reason, async_job_id, async_read)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`)
    .run(uuidv4(), run.user_id, run.id, run.sheet_id, job.row_id, dest, JSON.stringify({ items, copy }),
      items.length, STAGED, job.id, read);
  return true;
}

// In the row's result transaction: this read's staged parts go to the drain (or wait for fields, a test whose
// fields aren't picked yet), each told the file's total. Returns how many results they hold.
export function releaseStaged(userId: string, read: string, ready: boolean): number {
  const total = db.prepare(`SELECT IFNULL(SUM(item_count), 0) FROM enrichment_list_items WHERE async_read = ?
    AND status = 'pending' AND wait_reason = ? AND user_id = ?`).pluck()
    .get(read, STAGED, userId) as number;
  db.prepare(`UPDATE enrichment_list_items SET wait_reason = ?, part_total = ?, async_read = NULL,
      updated_at = datetime('now') WHERE async_read = ? AND status = 'pending' AND wait_reason = ? AND user_id = ?`)
    .run(ready ? null : 'fields', total, read, STAGED, userId);
  return total;
}
