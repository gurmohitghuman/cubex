// The rows a run stopped by a limit still follows (enrich-runner.ts): its ⏳ rows with a started job (a tool that
// answers later), found from the job records, never by walking every ⏳ row of the sheet each pass. The records are
// read a page at a time in index order (idx_eaj_sheet, then rowid: running jobs, then done ones), each page's rows
// read fresh, in row order within it, and stamped as runRows stamps them (lib/run-rows.ts). They are followed with
// the run's concurrency (no hold: following never starts a job), one row at a time per row.
import { db } from '../lib/db';
import { parseRowData } from '../lib/sql-rows';
import { PLACEHOLDER } from '../lib/placeholder-cells';
import type { RunRow } from '../lib/run-rows';
import type { EnrichRunConfig } from '../lib/enrich-run-config';
import { requestRunStamper } from '../lib/run-inputs/stampers';
import type { HTTPRunRow } from './http-runner-status';

const PAGE_ROWS = 500;

export async function* jobRows(
  run: HTTPRunRow, config: EnrichRunConfig, targets: number[] | null,
): AsyncGenerator<RunRow> {
  const column = run.master_column_name;
  if (!column) return;
  const page = db.prepare(`SELECT rowid AS k, row_id FROM enrichment_async_jobs
    WHERE sheet_id = ? AND tool_id = ? AND state = ? AND user_id = ? AND rowid > ? ORDER BY rowid LIMIT ?`);
  const read = db.prepare(`SELECT row_index, id, data FROM rows WHERE id IN (SELECT value FROM json_each(?))
    AND sheet_id = ? AND user_id = ? ORDER BY row_index`);
  const stamper = requestRunStamper(run, config);
  const inTargets = targets ? new Set(targets) : null;
  for (const state of ['running', 'done']) {
    for (let after = 0; ;) {
      const got = page.all(run.sheet_id, config.enrichment.toolId, state, run.user_id, after, PAGE_ROWS) as
        Array<{ k: number; row_id: string }>;
      if (got.length === 0) break;
      after = got[got.length - 1].k;
      const ids = [...new Set(got.map(g => g.row_id))];
      const rows = read.all(JSON.stringify(ids), run.sheet_id, run.user_id) as
        Array<{ row_index: number; id: string; data: string }>;
      for (const r of rows) {
        const data = parseRowData(r.data);
        if (data[column] !== PLACEHOLDER || (inTargets && !inTargets.has(r.row_index))) continue;
        yield { rowIndex: r.row_index, rowId: r.id, data, ...(stamper ? { stamp: stamper.stamp(r.data) } : {}) };
      }
    }
  }
}

// Follows the rows, at most `most` at once and never one row twice at once (a row with two job records shows up
// twice). follow answers true to stop (no treg key). Returns whether a follow stopped it.
export async function followJobRows(
  rows: AsyncIterable<RunRow>, most: number, follow: (row: RunRow) => Promise<boolean>, stop: () => boolean,
): Promise<boolean> {
  const out = new Set<Promise<void>>();
  const busy = new Set<string>();
  let refused = false;
  for await (const row of rows) {
    if (refused || stop()) break;
    const id = row.rowId ?? `#${row.rowIndex}`;
    if (busy.has(id)) continue;
    busy.add(id);
    const done: Promise<void> = follow(row)
      .then(r => { if (r) refused = true; }, () => { /* the follow logs its own errors */ })
      .finally(() => { out.delete(done); busy.delete(id); });
    out.add(done);
    if (out.size >= Math.max(1, most)) await Promise.race(out);
  }
  await Promise.allSettled([...out]);
  return refused;
}
