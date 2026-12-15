import { createHash } from 'crypto';
import { db } from './db';
import { TAB_ACTIVITY_COLUMNS } from './sheet-tab-activity';

// A short fingerprint of a table's name and its tab list (ids, names, order,
// descriptions, and what each tab's dot shows: runs going or paused on it and
// rows being added to it, lib/sheet-tab-activity.ts).
// The table GET hands it to the client and the sheet change-poll resolves when
// it moves, so a tab opened before a sheet was created, renamed, reordered or
// deleted elsewhere (the API, MCP, another tab) refreshes its tab bar. Null
// when the table is gone. Tables hold a handful of sheets, so this is one
// small indexed read.
export function sheetListKey(tableId: string, userId: string): string | null {
  const table = db.prepare('SELECT name FROM tables WHERE id = ? AND user_id = ? AND trash_id IS NULL')
    .get(tableId, userId) as
    { name: string } | undefined;
  if (!table) return null;
  const sheets = db.prepare(
    `SELECT id, name, description, ${TAB_ACTIVITY_COLUMNS} FROM sheets WHERE table_id = ? AND user_id = ?
      AND trash_id IS NULL AND test_of IS NULL ORDER BY position, created_at`,
  ).all(tableId, userId) as Array<{
    id: string; name: string; description: string | null; adding_rows: number; runs_going: number; runs_paused: number;
  }>;
  const h = createHash('sha1').update(table.name);
  // A tab's dot (runs going or paused on it, rows being added to it) moves the key too.
  for (const s of sheets) {
    h.update(`\u0000${s.id}\u0000${s.name}\u0000${s.adding_rows}\u0000${s.runs_going}\u0000${s.runs_paused}`
      + `\u0000${s.description ?? ''}`);
  }
  return h.digest('base64url').slice(0, 16);
}
