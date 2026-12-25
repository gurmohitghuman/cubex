// Room in a list job's destination sheet: its rows plus the results waiting
// to be added there, against the row limit. A full destination stops the run
// before it buys more results (enrich-runner.ts), keeps the results already
// bought waiting until there's room (enrich-list-drain.ts), and holds Resume
// and auto-run until rows are deleted there.
import { db } from '../lib/db';
import { MAX_ROWS_PER_SHEET } from '../lib/constants';
import { rowRoom } from '../lib/sql-helpers';

export interface DestRoom { name: string; room: number }

// Results still to add into the sheet (waiting for fields too: they will be).
function waitingInto(destSheetId: string, userId: string): number {
  return db.prepare(`SELECT IFNULL(SUM(item_count), 0) FROM enrichment_list_items
    WHERE dest_sheet_id = ? AND status = 'pending' AND user_id = ?`).pluck().get(destSheetId, userId) as number;
}

// Room for more results. While `wanted` of them fit, `room` may say fewer than there is room for (rowRoom): the runner
// asks each time it sizes rows, and counting a big sheet each time held the write lock.
export function destRoom(destSheetId: string, userId: string, wanted = 1): DestRoom | null {
  const name = db.prepare('SELECT name FROM sheets WHERE id = ? AND user_id = ?').pluck()
    .get(destSheetId, userId) as string | undefined;
  if (name === undefined) return null;
  const waiting = waitingInto(destSheetId, userId);
  return { name, room: rowRoom(destSheetId, userId, waiting + wanted) - waiting };
}

export const destFullMessage = (name: string): string =>
  `${name} is full (${MAX_ROWS_PER_SHEET.toLocaleString('en-US')} rows). Delete rows there, then Resume.`;
