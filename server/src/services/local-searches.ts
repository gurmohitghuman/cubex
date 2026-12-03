// A local business table's Searches rows made ready for its Maps search (Find businesses, any other start of its
// column: a rerun, a schedule, run_columns, a setup; and its auto-run): every row with an Area searches as the first
// rows do. An area added as a row gets the table's business as its Search when that is empty, and the table's country
// when the area lacks one (lib/local/areas.ts readySearch). A city table's city search the same way: an empty Search
// takes its category, a short state is written in full (lib/local/city-ready.ts). The columns are the ones the search
// reads (its input bindings and cities template, which a rename rewrites); one Searches no longer has is left
// alone. A row is judged on its ready cells, and
// they're written into the rows the run takes, one write a row (lib/ready-cells.ts):
// - a start: as seeding takes each row (services/enrich-seed-run.ts SeedReadier), in the same write as its ⏳, so the
//   start answers at once, a test run ("Run on 5 rows"), selected rows or a filter's rows write only those, and a
//   refusal fails the run;
// - auto-run: as its pick takes each row (services/autorun-pick.ts PickReadier), page by page; a row a page took may
//   still wait for a later tick (a later page refused, a repriced pick taking fewer, auto-run pausing), queued, its
//   cells written. A refusal takes nothing that tick, and one that lasts (a column only a webhook writes) pauses
//   auto-run with why.
// Decided (2026-12-02): the ready cells are an input fix-up, not a run's output. No run's undo journal holds them, so
// "Undo last run" leaves them. No auto-run hears them (a paid run would take rows nobody asked it to); clean, formula
// and lookup columns reading them follow, quiet, told by span (lib/derived-spans.ts), as after a run's start.
// A sample test's copy of Searches (sheets.test_of) never gets here: a list enrichment can't run on a test copy
// (services/sheet-test-store.ts LIST_ON_TEST_COPY, refused before seeding; its auto-run is off).
import { db } from '../lib/db';
import { MAX_ROWS_PER_SHEET } from '../lib/constants';
import { getSheetColumns } from '../lib/sql-helpers';
import { sheetBusyWith } from '../lib/sheet-busy';
import { oneTransaction } from '../lib/slices';
import { followQueued } from '../lib/autorun-kick';
import { readyColumns, writeReadyCells, type ReadyFills } from '../lib/ready-cells';
import { readySearch } from '../lib/local/areas';
import { SEARCH_SPEC, searchColumnsOf, type SearchColumns } from '../lib/local/spec';
import { CITY_TOOL, citySearchColumnsOf, type CitySearchColumns } from '../lib/local/city';
import { readyCity } from '../lib/local/city-ready';
import type { InputBinding } from '../lib/enrich-run-input';
import { isEnrichmentConfig } from '../lib/enrich-run-config';
import { recallChoices } from '../lib/enrich-run-recall';
import type { EnrichRunInput } from '../lib/enrich-run-input';
import type { HTTPAPIConfig } from '../lib/http-request-template';
import { bumpDataVersion, checkColumns, txnFailMessage } from './data-plane-shared';
import { loadLocal, type LocalRecord } from './local-store';
import type { PickReadier } from './autorun-pick';
import type { SeedReadier } from '../lib/enrich-seed';
import type { AutorunEntry } from './autorun-entry';

type Cells = Record<string, string>;
type Cols = { search: string | null; area: string };

// The table whose search this is: its Searches sheet searching into its Businesses with its mode's tool.
function tableOfSearch(userId: string, sheetId: string, toolId: string, dest: string | null): LocalRecord | null {
  if ((toolId !== SEARCH_SPEC.toolId && toolId !== CITY_TOOL) || !dest) return null;
  const r = loadLocal(userId, sheetId);
  if (!r || r.searches_sheet_id !== sheetId || r.businesses_sheet_id !== dest) return null;
  return (r.mode === 'cities') === (toolId === CITY_TOOL) ? r : null;
}
const colsOf = (c: SearchColumns): Cols | null => (c.area ? { search: c.search, area: c.area } : null);

// A city row's cells, by column name; null: none.
function cityCellsOf(r: LocalRecord, cols: CitySearchColumns, data: Cells): Cells | null {
  // With no Search column, only the city and state are readied.
  const cells = readyCity({ search: cols.search ? data[cols.search] : null, city: data[cols.city],
    state: data[cols.state] }, r);
  if (!cells) return null;
  const out: Cells = {
    ...(cells.search !== undefined && cols.search ? { [cols.search]: cells.search } : {}),
    ...(cells.city !== undefined ? { [cols.city]: cells.city } : {}),
    ...(cells.state !== undefined ? { [cols.state]: cells.state } : {}),
  };
  return Object.keys(out).length ? out : null;
}

// The table's row-ready cells for this search's columns, or null when Searches lacks the columns it reads.
function cellsFor(r: LocalRecord, inputs: Record<string, InputBinding>, columns: string[]):
  ((data: Cells) => Cells | null) | null {
  if (r.mode === 'cities') {
    const c = citySearchColumnsOf(inputs, columns);
    return c ? data => cityCellsOf(r, c, data) : null;
  }
  const cols = colsOf(searchColumnsOf(inputs, columns));
  return cols ? data => cellsOf(r, cols, data) : null;
}

// The cells that make a row ready, by column name; null: none. With no Search column, only the country is added.
function cellsOf(r: LocalRecord, cols: Cols, data: Cells): Cells | null {
  const area = data[cols.area];
  const cells = readySearch({ search: cols.search ? data[cols.search] : area, area }, r);
  const out: Cells = {
    ...(cells?.search !== undefined && cols.search ? { [cols.search]: cells.search } : {}),
    ...(cells?.area !== undefined ? { [cols.area]: cells.area } : {}),
  };
  return Object.keys(out).length ? out : null;
}

// Why the cells can't be written now (an edit's own checks: services/data-plane-shared.ts), or null. Lasting: a column
// only a webhook writes; a column gone (a rename's race) or a run holding one passes.
function refusal(sheetId: string, userId: string, fills: ReadyFills): { message: string; lasting: boolean } | null {
  const f = checkColumns(sheetId, userId, readyColumns(fills));
  if (!f) return null;
  const name = db.prepare('SELECT name FROM sheets WHERE id = ? AND user_id = ?').pluck().get(sheetId, userId);
  return { message: `Rows in ${String(name ?? 'Searches')} couldn't be made ready: `
    + txnFailMessage(f, MAX_ROWS_PER_SHEET), lasting: f.fail === 'protected_columns' };
}

// A start's readier (services/enrich-run-start.ts): null when the run isn't a local table's Maps search.
export function seedReadierFor(userId: string, sheetId: string, input: EnrichRunInput): SeedReadier | null {
  if (!input.list || input.saveOnly) return null;
  const r = tableOfSearch(userId, sheetId, input.toolId, 'sheetId' in input.list.dest ? input.list.dest.sheetId : null);
  const cells = r ? cellsFor(r, input.inputs, getSheetColumns(sheetId, userId)) : null;
  if (!cells) return null;
  return { cells, refusal: fills => refusal(sheetId, userId, fills)?.message ?? null };
}

// Auto-run's readier on a local table's Maps search (services/autorun-loop.ts). lasting(): why its last write was
// refused, when that won't pass by itself (the tick pauses auto-run with it).
export interface LocalPickReadier extends PickReadier { lasting(): string | null }
export function autorunReadier(e: AutorunEntry, config: HTTPAPIConfig): LocalPickReadier | null {
  if (!isEnrichmentConfig(config)) return null;
  const r = tableOfSearch(e.user_id, e.sheet_id, config.enrichment.toolId, config.enrichment.list?.destSheetId ?? null);
  const cells = r ? cellsFor(r, recallChoices(config, e.status_column).inputs, getSheetColumns(e.sheet_id, e.user_id))
    : null;
  if (!cells) return null;
  let lasting: string | null = null;
  return {
    cells,
    write: fills => {
      // The pick awaited between pages: another job (a sort, an import) may hold the sheet now.
      if (sheetBusyWith(e.sheet_id)) return false;
      const no = refusal(e.sheet_id, e.user_id, fills);
      if (no) { if (no.lasting) lasting = no.message; return false; }
      const readers = oneTransaction(() => {
        bumpDataVersion(e.sheet_id, e.user_id);
        return writeReadyCells(e.sheet_id, e.user_id, fills);
      });
      // No start or clear ends to kick them (lib/derived-spans.ts kickSpanReaders).
      for (const reader of readers) followQueued(reader);
      return true;
    },
    lasting: () => lasting,
  };
}
