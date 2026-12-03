// Which rows an auto-run takes next, read a page at a time (never the whole
// sheet): first the rows whose inputs were just written (autorun_pending),
// then new rows above the watermark, in row order. A queued row that isn't
// ready (an input still empty, "Only run if" fails) or already ran leaves the
// queue: writing one of its inputs queues it again. The watermark moves past
// every new row looked at, ready or not, and stops at the first row the run
// had no room for. The start re-checks each row inside its transaction.
// With a start delay (migration 072) a row waits until it has gone that long without a change: a waiting row since
// it was last queued (autorun-mark.ts queues it again on each write), a new row since its last write; the watermark
// stops before the first new row too young, so it is looked at again next time.
// A readier (PickReadier, below) gives each row looked at its cells before it is decided.
import { db } from '../lib/db';
import { AUTORUN_SCAN_PAGE } from '../lib/constants';
import { parseRowData } from '../lib/sql-rows';
import { yieldToRequests } from '../lib/slices';
import { asBulkWriter } from '../lib/bulk-slices';
import { candidateVerdict, hasRun, type CandidatePlan } from '../lib/autorun-rules';
import type { AutorunEntry } from './autorun-entry';

export interface PickedRow { id: string; fromPending: boolean }
export interface Picked { rows: PickedRow[]; watermark: number }

// Cells a row gets before it is decided (a local business table's Maps search fills an added area's Search and
// country: services/local-searches.ts), and their write, page by page, into the rows the page takes (by rowid). Those
// rows may still not run this tick: a later page's write refused, a repriced second pick taking fewer, or the run's
// preparation pausing auto-run. They stay queued (or past the watermark) and run later, their cells written. A write
// refused (false): the pick takes nothing this time and the watermark stays; the refused page's rows and those taken
// before stay queued (rows decided on earlier pages not to run, having run or still waiting for an input, leave it,
// as with no readier).
type Fills = Map<number, Record<string, string>>;
export interface PickReadier {
  cells(data: Record<string, string>): Record<string, string> | null;
  write(fills: Fills): boolean;
}

const PENDING_PAGE = 500;
// New rows looked at per sweep: a million-row import is worked through over
// several sweeps instead of one long one.
const NEW_ROWS_PER_SWEEP = 50_000;

// Whether a row is taken, decided with the cells `ready` gives it (kept in `fills`, to write, when it is). A row that
// ran gets none worked out: they never change that.
function takes(data: Record<string, string>, rowid: number, plan: CandidatePlan, fromPending: boolean,
  ready: PickReadier | null, fills: Fills): boolean {
  const cells = ready && !hasRun(data, plan.statusColumn, fromPending) ? ready.cells(data) : null;
  if (candidateVerdict(cells ? { ...data, ...cells } : data, plan, fromPending) !== 'take') return false;
  if (cells) fills.set(rowid, cells);
  return true;
}

// One page of queued rows, read and decided in one transaction (a slice of a
// bulk writer, its WAL copied back on the checkpoint worker's thread: lib/bulk-slices.ts):
// a write that queues a row again after it was read can't be lost to this page's delete.
function pendingPage(e: AutorunEntry, plan: CandidatePlan, after: string, room: number, due: string,
  ready: PickReadier | null): { taken: string[]; last: string | null; refused?: true } {
  const taken: string[] = [];
  let last: string | null = null;
  const rows = db.prepare(`SELECT p.row_id AS id, r.rowid AS rowid, r.data AS data, r.sheet_id AS sheet
    FROM autorun_pending p
    LEFT JOIN rows r ON r.id = p.row_id WHERE p.autorun_id = ? AND p.row_id > ? AND p.created_at <= ?
    ORDER BY p.row_id LIMIT ?`)
    .all(e.id, after, due, PENDING_PAGE) as
    Array<{ id: string; rowid: number; data: string | null; sheet: string | null }>;
  const forget: string[] = [];
  const fills: Fills = new Map();
  for (const r of rows) {
    if (taken.length >= room) break;
    last = r.id;
    if (r.data === null || r.sheet !== e.sheet_id) { forget.push(r.id); continue; }
    if (takes(parseRowData(r.data), r.rowid, plan, true, ready, fills)) taken.push(r.id);
    else forget.push(r.id);
  }
  // In this page's transaction, before its delete.
  if (fills.size && !ready!.write(fills)) return { taken: [], last: null, refused: true };
  if (forget.length) {
    db.prepare('DELETE FROM autorun_pending WHERE autorun_id = ? AND row_id IN (SELECT value FROM json_each(?))')
      .run(e.id, JSON.stringify(forget));
  }
  return { taken, last };
}

// The latest change a row may have had and be due now, as SQLite writes its times ('YYYY-MM-DD HH:MM:SS', UTC).
const dueBy = (delayS: number): string => db.prepare("SELECT datetime('now', ?)").pluck()
  .get(`-${Math.max(0, delayS)} seconds`) as string;

export async function pickRows(e: AutorunEntry, plan: CandidatePlan, limit: number, ready: PickReadier | null = null):
  Promise<Picked> {
  const taken = new Map<string, boolean>();
  const delay = e.start_delay_s ?? 0;
  const due = dueBy(delay);
  const refused: Picked = { rows: [], watermark: e.watermark_row_index };
  let stopped = false;
  // Most sweeps find nothing queued (or nothing due yet): no writer then.
  if (db.prepare('SELECT 1 FROM autorun_pending WHERE autorun_id = ? AND created_at <= ? LIMIT 1').get(e.id, due)) {
    await asBulkWriter(async w => {
      for (let after = ''; taken.size < limit;) {
        const page = await w.slice(() => pendingPage(e, plan, after, limit - taken.size, due, ready));
        if (page.refused) { stopped = true; return; }
        for (const id of page.taken) taken.set(id, true);
        if (page.last === null) break;
        after = page.last;
      }
    });
  }
  if (stopped) return refused;

  let watermark = e.watermark_row_index;
  const scan = db.prepare(`SELECT id, rowid, row_index, data, updated_at FROM rows WHERE sheet_id = ? AND user_id = ?
    AND row_index > ? ORDER BY row_index LIMIT ?`);
  let young = false;
  for (let looked = 0; taken.size < limit && looked < NEW_ROWS_PER_SWEEP && !young;) {
    const rows = scan.all(e.sheet_id, e.user_id, watermark, AUTORUN_SCAN_PAGE) as
      Array<{ id: string; rowid: number; row_index: number; data: string; updated_at: string }>;
    if (rows.length === 0) break;
    const fills: Fills = new Map();
    for (const r of rows) {
      if (taken.size >= limit) break;
      if (delay > 0 && r.updated_at > due) { young = true; break; }
      if (!taken.has(r.id) && takes(parseRowData(r.data), r.rowid, plan, false, ready, fills)) {
        taken.set(r.id, false);
      }
      watermark = r.row_index;
    }
    if (fills.size && !ready!.write(fills)) return refused;
    looked += rows.length;
    await yieldToRequests();
  }
  return { rows: [...taken].map(([id, fromPending]) => ({ id, fromPending })), watermark };
}
