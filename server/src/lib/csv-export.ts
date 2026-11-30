// Shared CSV builder for the UI export route and /api/v1 (extracted from
// routes/sheets-csv-export.ts verbatim). escapeCsvCell neutralizes formula
// injection (=, +, -, @, \t, \r first chars) — this is the boundary where CSV
// injection matters: the spreadsheet app the user opens the file in. Writing a
// sheet out a page at a time lives in lib/csv-write.ts.
import type { Response } from 'express';
import { db } from './db';
import { getSheetColumns, parseRowData } from './sql-helpers';
import { contentDispositionFilename } from './csv-safety';
import { withSheetRead } from './sheet-busy';
import {
  csvHeader, csvLine, eachPage, exportFileBase, responseTurn, responseWriter, writeSheetCsv, writeSheetJsonl,
  type SheetExportPlan,
} from './csv-write';
// Reuses read_rows' filter (services/row-filter.ts) rather than a second
// implementation, so `where` means exactly the same thing on both tools.
// (lib -> services is the unusual direction; row-filter itself only depends on
// lib, so there's no cycle, and lib/server-lifecycle.ts sets the same precedent.)
import { prepareWhere } from '../services/row-filter';
import { applyView } from '../services/view-read';
import type { WhereItem } from './row-filter/where';

export type CsvExport =
  | {
      ok: true; sheetName: string; csv: string; columns: string[];
      // Rows in `csv`, and every row the filter matched. They differ only
      // when the CSV reached maxChars and the rest was left out (truncated);
      // then matchingRows is the sheet's row count without a filter, and null
      // (not counted) with one: counting would read the rest of the sheet.
      rowCount: number; matchingRows: number | null; truncated: boolean;
    }
  | { fail: 'not_found' }
  | { fail: 'empty' }
  | { fail: 'invalid'; error: string }
  | { fail: 'busy'; error: string };

export interface CsvExportOptions {
  // Subset + ORDER of columns to emit. Omitted = every column in sheet order.
  columns?: string[];
  // Row filter, the same `where` read_rows accepts (lib/row-filter/where.ts).
  where?: WhereItem[];
  // A saved view (id, name, or "active"): its filters ANDed with `where`, its
  // visible columns unless `columns` is given (services/view-read.ts).
  view?: string;
  // The part of `where` a saved view gave (a download link keeps it): its
  // run-state rules aren't refused (services/row-filter.ts prepareWhere).
  saved?: WhereItem[];
  // Every cell exactly as it is, with no formula guard, for a file going into another tool (CRMs and sending
  // tools keep the guard's quote): lib/csv-write.ts escapeCsvCellRaw.
  raw?: boolean;
  // Stop (never at half a row) once the CSV would pass this many characters.
  // Default: no limit.
  maxChars?: number;
}

export type ExportSelection = Pick<CsvExportOptions, 'columns' | 'where' | 'view' | 'saved' | 'raw'>;

// What an export writes: the columns (the same verified list the grid shows,
// column_order, or the caller's subset in the caller's order) and the filter.
// Checked BEFORE any row is read: a typo'd column name must be a clean error,
// not a CSV silently full of blanks (the failure mode a caller can't see).
export function planSheetExport(
  sheetId: string, userId: string, options: ExportSelection = {},
): SheetExportPlan | { fail: 'not_found' } | { fail: 'invalid'; error: string } {
  const sheet = db.prepare('SELECT name FROM sheets WHERE id = ? AND user_id = ? AND trash_id IS NULL')
    .get(sheetId, userId) as { name: string } | undefined;
  if (!sheet) return { fail: 'not_found' };
  const opts = applyView(sheetId, userId, options.view, options);
  if (!opts) return { fail: 'not_found' };
  if ('error' in opts) return { fail: 'invalid', error: opts.error };
  // selfHeal=false: an export never writes.
  const allColumns = getSheetColumns(sheetId, userId, false);
  let columns = allColumns;
  if (opts.columns?.length) {
    const known = new Set(allColumns);
    const unknown = opts.columns.filter(c => !known.has(c));
    if (unknown.length > 0) {
      return { fail: 'invalid', error: `Unknown column(s): ${unknown.join(', ')}. Use get_sheet to list them.` };
    }
    // Caller's order wins — they may want a different layout than the sheet's.
    columns = opts.columns;
  }
  const raw = options.raw ? { raw: true } : {};
  if (!opts.where?.length) return { sheetName: sheet.name, columns, ...raw };
  const prepared = prepareWhere(sheetId, userId, opts.where, allColumns, opts.saved);
  if ('error' in prepared) return { fail: 'invalid', error: prepared.error };
  return { sheetName: sheet.name, columns, filter: prepared.ok.filter, ...raw };
}

// Build a sheet's CSV, optionally projected to a column subset and filtered to
// matching rows.
//
// Projection/filtering exist because returning the WHOLE sheet as one string is
// usually the expensive option, not the cheap one: an agent asking for 300 rows
// x 4 columns out of 1,735 x 18 paid ~26x the cells it needed, which is worse
// than the paged read_rows it was told to prefer (dogfood, 2026-07-25). The
// filtering itself is not new — queryRows has done it for read_rows all along;
// it simply was not wired to this path.
export async function buildSheetCsv(
  sheetId: string, userId: string, opts: CsvExportOptions = {},
): Promise<CsvExport> {
  const plan = planSheetExport(sheetId, userId, opts);
  if ('fail' in plan) return plan;
  const { columns, filter, raw } = plan;

  // Rows a page at a time between requests (SQLite checks the filter; each
  // passing row's JSON is parsed once), holding off heavy operations meanwhile.
  const maxChars = opts.maxChars ?? Number.POSITIVE_INFINITY;
  const outcome = await withSheetRead(sheetId, async (): Promise<CsvExport> => {
    const lines = [csvHeader(columns, raw)];
    let chars = lines[0].length, sheetRows = 0, truncated = false;
    await eachPage(sheetId, userId, rows => {
      for (const json of rows) {
        sheetRows++;
        if (json === null) continue;
        const line = csvLine(columns, parseRowData(json), raw);
        if (chars + 2 + line.length > maxChars) { truncated = true; return false; }
        lines.push(line);
        chars += 2 + line.length;
      }
      return true;
    }, filter);
    const rowCount = lines.length - 1;
    const matchingRows = !truncated ? rowCount
      : filter ? null
      : (db.prepare('SELECT COUNT(*) AS n FROM rows WHERE sheet_id = ? AND user_id = ?').get(sheetId, userId) as { n: number }).n;
    // An empty SHEET is 'empty' (the historical contract the UI route 400s on).
    // A filter that matched nothing is NOT empty — it's a valid result, and the
    // caller still wants the header row to know the query ran.
    if (sheetRows === 0) return { fail: 'empty' };
    return {
      ok: true, sheetName: plan.sheetName, csv: lines.join('\r\n'), columns,
      rowCount, matchingRows, truncated,
    };
  });
  return 'busy' in outcome && typeof outcome.busy === 'string' ? { fail: 'busy', error: outcome.busy } : outcome as CsvExport;
}

// The sheet (or a view, or a selection of it) as a CSV download, written to `res` a page of rows at a time
// between requests: a million-row export holds one page in memory and never
// freezes the server. Same columns, escaping, row order and line breaks as
// buildSheetCsv. Heavy operations (a sort, an import, a column rewrite) wait
// until it finishes (lib/sheet-busy.ts), so rows can't move under its cursor;
// rows added past its last row meanwhile aren't in it (eachPage, lib/csv-write.ts);
// writes wait for the client to drain, and a client that leaves stops it.
// Sends headers and body itself and returns 'ok'; otherwise sends nothing.
// format 'jsonl': the same rows as JSON lines (lib/csv-write.ts jsonLine), a .jsonl file.
export type ExportFormat = 'csv' | 'jsonl';
export const EXPORT_FORMATS: readonly ExportFormat[] = ['csv', 'jsonl'];
export const exportContentType = (format: ExportFormat): string =>
  (format === 'jsonl' ? 'application/x-ndjson; charset=utf-8' : 'text/csv; charset=utf-8');

export async function streamSheetCsv(
  sheetId: string, userId: string, res: Response, selection: ExportSelection = {}, format: ExportFormat = 'csv',
): Promise<'ok' | 'gone' | 'not_found' | 'empty' | { busy: string } | { invalid: string }> {
  // Its turn on the connection first (responseTurn): the sheet is held only while this export can send, and the
  // plan is the sheet as it is then (a column renamed while an earlier download had the connection).
  if (!await responseTurn(res)) return 'gone';
  const plan = planSheetExport(sheetId, userId, selection);
  if ('fail' in plan) return plan.fail === 'not_found' ? 'not_found' : { invalid: plan.error };
  if (!db.prepare('SELECT 1 FROM rows WHERE sheet_id = ? AND user_id = ? LIMIT 1').get(sheetId, userId)) return 'empty';
  return withSheetRead(sheetId, async () => {
    res.setHeader('Content-Type', exportContentType(format));
    res.setHeader('Content-Disposition', contentDispositionFilename(exportFileBase(plan), format));
    await (format === 'jsonl' ? writeSheetJsonl : writeSheetCsv)(sheetId, userId, plan, responseWriter(res));
    res.end();
    return 'ok' as const;
  });
}
