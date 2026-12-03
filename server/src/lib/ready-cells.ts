// Cells a row gets before a run takes it (a local business table's Maps search: services/local-searches.ts), written
// once a row: its cells in one json_set, with seeding's ⏳ in the run's columns (`placeholders`, their JSON paths) in
// the same write when seeding takes it (services/enrich-seed-run.ts). Inside the caller's transaction; the caller
// journals the run's columns first, and the cells go in no undo journal (an input fix-up, not a run's output).
// The clean, formula and lookup columns reading them are told by span (lib/derived-spans.ts), as a run's start tells
// the readers of its own columns: one record a write, whatever the number of readers, never a queue entry a row and
// reader. The span names no run, so a cancel's dropRunSpans leaves it: the cells stay whatever becomes of the run.
import type { Statement } from 'better-sqlite3';
import { db } from './db';
import { PLACEHOLDER } from './placeholder-cells';
import { jsonPath } from './sql-rows';
import { derivedReaderIds } from './autorun-mark';
import { tellDerivedSpan } from './derived-spans';

type Cells = Record<string, string>;
export type ReadyFills = Map<number, Cells>;   // rowid: its cells, by column name

export const readyColumns = (fills: ReadyFills): Set<string> =>
  new Set([...fills.values()].flatMap(cells => Object.keys(cells)));

// Returns the readers told (to kick, when the caller is the API process and no job ends to kick them).
export function writeReadyCells(sheetId: string, userId: string, fills: ReadyFills, placeholders: string[] = []):
  string[] {
  if (fills.size === 0) return [];
  const marks = placeholders.map(() => `, ?, '${PLACEHOLDER}'`).join('');
  const byCount = new Map<number, Statement>();
  const told: number[] = [];
  for (const [rowid, cells] of fills) {
    const pairs = Object.entries(cells);
    let write = byCount.get(pairs.length);
    if (!write) {
      write = db.prepare(`UPDATE rows SET data = json_set(data${', ?, ?'.repeat(pairs.length)}${marks}),
        updated_at = datetime('now') WHERE rowid = ? AND +sheet_id = ? AND +user_id = ?`);
      byCount.set(pairs.length, write);
    }
    const r = write.run(...pairs.flatMap(([column, value]) => [jsonPath(column), value]), ...placeholders, rowid,
      sheetId, userId);
    if (r.changes > 0) told.push(rowid);
  }
  told.sort((a, b) => a - b);
  const readers = derivedReaderIds(sheetId, userId, readyColumns(fills));
  tellDerivedSpan(sheetId, userId, readers, told);
  return readers;
}
