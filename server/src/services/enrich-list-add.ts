// Over 200 lines: one journal row added in one transaction (room, earlier rows replaced, rows, source cell).
// Adding one journal row's results as rows (services/enrich-list-drain.ts
// calls addListItemsIn in a slice of its bulk writer, once neither sheet is
// busy, checked in that slice; it's synchronous, so none can start meanwhile).
// Over 200 lines: the add in one transaction, and the stop for a full sheet after it.
// ONE transaction:
// re-read the journal row (still pending), append its rows where appends go
// (nextRowIndex, under the row limit), record where each came from
// (enrichment_list_rows), move the rows the same source row added there
// before to the trash (a rerun replaces them; after the append, so their
// positions are never reused), write the source row's status cell, drop the journal row,
// and tell open tabs. All of it commits or none: a restart never adds twice.
// A keep-mode run (lib/enrich-list.ts `keep`) moves nothing to the trash: it
// adds only results the destination never saw (services/enrich-list-seen.ts).
// More earlier rows than one trash slice go first, a slice per transaction
// (the drain's next slice each), so no add holds the database over thousands of
// rows; the rows left are the journal, so a restart goes on from there.
import { db } from '../lib/db';
import {
  ENRICH_LIST_RECOUNT_SLACK, MAX_COLUMNS_PER_SHEET, MAX_ROWS_PER_SHEET, TRASH_SLICE_ROWS,
} from '../lib/constants';
import { appendColumnsToOrder, getSheetColumns, countRows } from '../lib/sql-helpers';
import { nextRowIndex } from '../lib/sheet-busy';
import { settleRows } from './auto-dedupe-settle';
import { redactError } from '../lib/redact';
import { listOf, type EnrichRunConfig } from '../lib/enrich-run-config';
import { dedupeKey, dedupeKeys, itemCells, listCell, type EnrichListConfig } from '../lib/enrich-list';
import { autorunRowsRemoved } from '../lib/autorun-mark';
import { stopForRoom, writeSourceCell } from './enrich-list-source';
import { destRunBlocker, olderWaitsForRun, type DestRun } from './enrich-list-dest-run';
import { orderedUuid } from '../lib/ordered-id';
import { trashReplacedRows } from './trash-replaced';
import { noteSeen, seenCheck } from './enrich-list-seen';
import { rowsChanged } from '../lib/rows-changed';

interface Journal {
  id: string; user_id: string; run_id: string; source_sheet_id: string; source_row_id: string;
  dest_sheet_id: string; items_json: string; item_count: number; wait_reason: string | null;
  // One part of a job's results file (services/enrich-async-journal.ts), and the file's rows: the parts add up.
  async_job_id: string | null; part_total: number | null;
}
// done: the status words a row with no results ends with (its rerun only
// removes the rows it added before).
interface Payload { items: unknown[]; copy: Record<string, string>; done?: string }

export type AddOutcome =
  | { added: number; skipped: number }
  | { wait: 'fields' | 'room' | 'dest_run' | 'replacing' }
  | { gone: true };

// The destination's row count through one drain round: counted once, carried
// on, counted again near the row limit (rows a webhook appended meanwhile).
export interface DestCount { rows: number | null }

const bump = (sheetId: string, userId: string) => db.prepare(
  "UPDATE sheets SET data_version = data_version + 1, updated_at = datetime('now') WHERE id = ? AND user_id = ?",
).run(sheetId, userId);

// The rows this source row added to the destination before through this
// column (its runs: a renamed column keeps them), still there or not. From the
// source row's own provenance rows, each run looked up by id: never every run
// of the column (auto-run leaves one per batch).
// A part of a job's results never replaces the rows its own run's other parts added.
// At most one more than a trash slice: more than a slice go a slice at a time.
function earlierRows(
  j: Journal, column: string, part: boolean,
): Array<{ dest_row_id: string; row_index: number | null }> {
  return db.prepare(`SELECT l.dest_row_id, r.row_index FROM enrichment_list_rows l
    LEFT JOIN rows r ON r.id = l.dest_row_id
    WHERE l.source_row_id = ? AND l.dest_sheet_id = ? AND l.user_id = ? AND (? = 0 OR l.run_id <> ?)
      AND EXISTS (SELECT 1 FROM http_runs hr
      WHERE hr.id = l.run_id AND hr.sheet_id = ? AND hr.user_id = ? AND hr.master_column_name = ?)
    LIMIT ?`)
    .all(j.source_row_id, j.dest_sheet_id, j.user_id, part ? 1 : 0, j.run_id, j.source_sheet_id, j.user_id, column,
      TRASH_SLICE_ROWS + 1) as Array<{ dest_row_id: string; row_index: number | null }>;
}

// Earlier rows moved to the trash (a rerun replaces them) and forgotten as this source row's.
function replaceEarlier(j: Journal, earlier: Array<{ dest_row_id: string; row_index: number | null }>): void {
  const live = earlier.filter(e => e.row_index !== null).map(e => e.dest_row_id);
  // Into the trash, never deleted outright: an answer that came back short
  // (a provider's bad day) must not cost the rows it replaced.
  trashReplacedRows(j.dest_sheet_id, j.user_id, live);
  db.prepare(`DELETE FROM enrichment_list_rows WHERE dest_row_id IN (SELECT value FROM json_each(?))
    AND user_id = ?`).run(JSON.stringify(earlier.map(e => e.dest_row_id)), j.user_id);
  if (live.length) autorunRowsRemoved(j.dest_sheet_id, j.user_id);
}

// A job's results added in parts: the source row keeps saying they are being added while other parts are on their
// way, then counts them all (what this run's parts added, and the rest of the file's rows as already there).
function partWords(j: Journal): string {
  const added = db.prepare(`SELECT COUNT(*) FROM enrichment_list_rows WHERE run_id = ? AND source_row_id = ?
    AND user_id = ?`).pluck().get(j.run_id, j.source_row_id, j.user_id) as number;
  const coming = db.prepare(`SELECT IFNULL(SUM(item_count), 0) FROM enrichment_list_items WHERE run_id = ?
    AND source_row_id = ? AND status = 'pending' AND id <> ? AND user_id = ?`).pluck()
    .get(j.run_id, j.source_row_id, j.id, j.user_id) as number;
  if (coming > 0) return listCell.adding(j.part_total ?? added + coming);
  return listCell.added(added, Math.max(0, (j.part_total ?? added) - added));
}

// Waiting for a paused run on the destination (services/enrich-list-dest-run.ts):
// recorded, and the source row names the run, the first time.
function waitForRun(j: Journal, column: string | null, name: string, run: DestRun | null): AddOutcome {
  if (j.wait_reason !== 'dest_run') {
    db.prepare("UPDATE enrichment_list_items SET wait_reason = 'dest_run', updated_at = datetime('now') WHERE id = ?")
      .run(j.id);
    if (run?.paused) writeSourceCell(j, column, listCell.waitingPausedRun(j.item_count, name, run.column));
  }
  return { wait: 'dest_run' };
}

// A result already added: a row of the destination has its key, but for those this add replaces.
function addedCheck(j: Journal, replaced: Set<string>): (key: string) => boolean {
  const there = db.prepare(`SELECT l.dest_row_id FROM enrichment_list_rows l JOIN rows r ON r.id = l.dest_row_id
    WHERE l.dest_sheet_id = ? AND l.dedupe_key = ? AND l.user_id = ?`);
  return key => (there.all(j.dest_sheet_id, key, j.user_id) as Array<{ dest_row_id: string }>)
    .some(r => !replaced.has(r.dest_row_id));
}

// Cells of each row to add, skipping results already added (when asked).
// again: keys of the results skipped because the destination had them. In
// keep mode a result has a key per path it fills: seen when any one was, and
// `keys` (each row's, and again's) notes them all.
function rowsToAdd(list: EnrichListConfig, payload: Payload, there: (key: string) => boolean): {
  rows: Array<{ cells: Record<string, string>; key: string | null; keys: string[] }>; skipped: number; again: string[];
} {
  const copied: Record<string, string> = {};
  for (const c of list.copy) copied[c.to] = payload.copy[c.id] ?? '';
  const seen = new Set<string>();
  const rows: Array<{ cells: Record<string, string>; key: string | null; keys: string[] }> = [];
  const again: string[] = [];
  let skipped = 0;
  for (const item of payload.items) {
    const keys = !list.dedupe ? [] : list.keep ? dedupeKeys(item, list.dedupe.path, list.dedupe.also)
      : [dedupeKey(item, list.dedupe.path, list.dedupe.also)].filter((k): k is string => k !== null);
    if (keys.some(k => seen.has(k))) { skipped++; continue; }
    if (keys.some(there)) { skipped++; again.push(...keys); continue; }
    for (const k of keys) seen.add(k);
    rows.push({ cells: { ...copied, ...itemCells(item, list.fields ?? []) }, key: keys[0] ?? null, keys });
  }
  return { rows, skipped, again };
}

// The run a full sheet stops (stopForRoom), once the add's transaction has committed.
export interface AddStop { runId: string; name: string }

// Tests only: one journal row's add in its own transaction, the stop after it (the drain uses addListItemsIn).
export function addListItems(journalId: string, count: DestCount = { rows: null }): AddOutcome {
  for (;;) {
    const { out, stop } = db.transaction(() => addListItemsIn(journalId, count)).immediate();
    if (stop) stopAfterAdd(stop);
    if (!('wait' in out) || out.wait !== 'replacing') return out;
  }
}

// The wait is recorded either way: a stop that fails here is tried again next round.
export function stopAfterAdd(stop: AddStop): void {
  try { stopForRoom(stop.runId, stop.name); } catch (error) {
    console.error(`Stopping run ${stop.runId} for a full sheet failed (tried again):`, redactError(error));
  }
}

// The add itself. Call inside a transaction, then stopAfterAdd(stop) once it commits.
export function addListItemsIn(journalId: string, count: DestCount): { out: AddOutcome; stop: AddStop | null } {
  let out: AddOutcome = { gone: true };
  let stopRunId: string | null = null, stopName = '';
  const add = (): void => {
    const j = db.prepare(`SELECT id, user_id, run_id, source_sheet_id, source_row_id, dest_sheet_id, items_json,
      item_count, wait_reason, async_job_id, part_total FROM enrichment_list_items WHERE id = ? AND status = 'pending'`)
      .get(journalId) as Journal | undefined;
    if (!j) return;
    const run = db.prepare('SELECT config, master_column_name FROM http_runs WHERE id = ? AND user_id = ?')
      .get(j.run_id, j.user_id) as { config: string; master_column_name: string | null } | undefined;
    const name = db.prepare('SELECT name FROM sheets WHERE id = ? AND user_id = ? AND trash_id IS NULL').pluck()
      .get(j.dest_sheet_id, j.user_id) as string | undefined;
    if (!run || name === undefined) return;     // deleted with its run or sheet: the journal row goes too
    let config: EnrichRunConfig | null = null;
    try { config = JSON.parse(run.config); } catch { /* below */ }
    const list = listOf(config);
    const column = run.master_column_name;
    const payload = JSON.parse(j.items_json) as Payload;
    // No field to fill (its last column was deleted): it waits for fields to be
    // picked again. Removing earlier rows needs none.
    if (!list || (!list.fields?.length && payload.items.length > 0)) {
      db.prepare("UPDATE enrichment_list_items SET wait_reason = 'fields', updated_at = datetime('now') WHERE id = ?")
        .run(j.id);
      writeSourceCell(j, column, listCell.waitingFields(j.item_count));
      out = { wait: 'fields' };
      return;
    }
    if (column && olderWaitsForRun(j, column)) {
      out = waitForRun(j, column, name, destRunBlocker(j.dest_sheet_id, j.user_id));
      return;
    }
    const earlier = column && !list.keep ? earlierRows(j, column, j.async_job_id !== null) : [];
    const live = earlier.filter(e => e.row_index !== null);
    // A pending or running one ends by itself: still being added, tried again next round.
    const blocker = live.length ? destRunBlocker(j.dest_sheet_id, j.user_id) : null;
    if (blocker) { out = blocker.paused ? waitForRun(j, column, name, blocker) : { wait: 'dest_run' }; return; }
    if (earlier.length > TRASH_SLICE_ROWS) {
      replaceEarlier(j, earlier.slice(0, TRASH_SLICE_ROWS));
      writeSourceCell(j, column, listCell.replacing);
      bump(j.dest_sheet_id, j.user_id);
      out = { wait: 'replacing' };
      return;
    }
    const there = list.keep ? seenCheck(j.dest_sheet_id, j.user_id)
      : addedCheck(j, new Set(earlier.map(e => e.dest_row_id)));
    const { rows, skipped, again } = rowsToAdd(list, payload, there);

    let have = count.rows;
    const after = (n: number) => n - live.length + rows.length;
    if (have === null || after(have) > MAX_ROWS_PER_SHEET - ENRICH_LIST_RECOUNT_SLACK) {
      have = countRows(j.dest_sheet_id, j.user_id);
    }
    count.rows = have;
    if (after(have) > MAX_ROWS_PER_SHEET) {
      if (j.wait_reason !== 'room') {
        db.prepare("UPDATE enrichment_list_items SET wait_reason = 'room', updated_at = datetime('now') WHERE id = ?")
          .run(j.id);
        writeSourceCell(j, column, listCell.waitingRoom(rows.length, name));
      }
      stopRunId = j.run_id; stopName = name;
      out = { wait: 'room' };
      return;
    }

    // Columns the rows fill that the sheet no longer lists come back, as a
    // webhook's do; past the column limit their values are left out.
    const listed = getSheetColumns(j.dest_sheet_id, j.user_id, false);
    const wanted = [...new Set([...list.copy.map(c => c.to), ...(list.fields ?? []).map(f => f.columnName)])];
    const missing = wanted.filter(c => !listed.includes(c));
    const room = Math.max(0, MAX_COLUMNS_PER_SHEET - listed.length);
    appendColumnsToOrder(j.dest_sheet_id, j.user_id, missing.slice(0, room));
    const dropped = new Set(missing.slice(room));

    let next = nextRowIndex(j.dest_sheet_id, j.user_id);
    const insert = db.prepare('INSERT INTO rows (id, sheet_id, user_id, row_index, data) VALUES (?, ?, ?, ?, ?)');
    const from = db.prepare(`INSERT INTO enrichment_list_rows (dest_row_id, user_id, dest_sheet_id, source_sheet_id,
      source_row_id, status_column, run_id, dedupe_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    const rids: number[] = [];
    const ids = new Set<string>();
    for (const r of rows) {
      const id = orderedUuid();
      for (const c of dropped) delete r.cells[c];
      rids.push(Number(insert.run(id, j.dest_sheet_id, j.user_id, next++, JSON.stringify(r.cells)).lastInsertRowid));
      ids.add(id);
      from.run(id, j.user_id, j.dest_sheet_id, j.source_sheet_id, j.source_row_id, column ?? '', j.run_id, r.key);
    }
    rowsChanged(j.dest_sheet_id);
    if (list.keep) {
      noteSeen(j.dest_sheet_id, j.user_id, j.run_id, [...rows.flatMap(r => r.keys), ...again]);
    }
    if (earlier.length) replaceEarlier(j, earlier);
    // Auto-dedupe in the other sheet: a row it already has isn't added again (or replaces it).
    const deduped = settleRows(j.dest_sheet_id, j.user_id, rids, 'arrived');
    const notKept = deduped?.removed.filter(r => ids.has(r.id)).length ?? 0;
    const added = rows.length - notKept;
    count.rows = after(have) - (deduped?.removed.length ?? 0);
    const empty = payload.items.length === 0 && payload.done !== undefined;
    writeSourceCell(j, column, empty ? payload.done as string
      : j.async_job_id !== null ? partWords(j) : listCell.added(added, skipped + notKept));
    db.prepare('DELETE FROM enrichment_list_items WHERE id = ?').run(j.id);
    db.prepare('UPDATE http_runs SET list_rows_added = list_rows_added + ? WHERE id = ? AND user_id = ?')
      .run(added, j.run_id, j.user_id);
    bump(j.dest_sheet_id, j.user_id);
    out = { added, skipped: skipped + notKept };
  };
  add();
  return { out, stop: stopRunId ? { runId: stopRunId, name: stopName } : null };
}
