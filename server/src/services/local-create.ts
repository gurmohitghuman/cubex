// A local business table: one implementation for the app, /api/v1 and MCP.
// A new table "Local: <business> in <area>" with a Searches sheet (one row per
// area, and "Businesses found": a list set up and not run that adds the
// businesses Google Maps finds to Businesses, keeping the ones found before), a
// Businesses sheet (the search's fields, the free Domain formula, and the
// steps picked, set up and not run), a Reviews sheet when reviews are picked,
// and a Matches view on Businesses when the table has filters. Nothing that
// costs money runs: Find businesses takes the person's click or an agent's
// call (services/local-find.ts). Each run is checked against treg's catalog
// first, then everything goes in one transaction. It is an ordinary table:
// deleting it puts it in the trash. Its History opens with "Made the local business table".
import { v4 as uuidv4 } from 'uuid';
import { db } from '../lib/db';
import { appendColumnsToOrder } from '../lib/sql-helpers';
import { createSheetTxn } from '../lib/sheet-crud-helpers';
import { writeColumnDescription } from '../lib/column-descriptions';
import { logSheetChange, withoutChangeLog } from '../lib/change-log';
import { MAX_COLUMNS_PER_SHEET, MAX_TABLE_NAME_LENGTH } from '../lib/constants';
import {
  BUSINESS_COLUMNS as B, COLUMN_WORDS, LOCAL_SHEETS, REVIEW_COLUMN_WORDS, SEARCH_COLUMNS as Q, SEARCH_COLUMN_WORDS,
  SHEET_WORDS, localTableBase,
} from '../lib/local/names';
import {
  DOMAIN_FORMULA, MATCHES_VIEW, REVIEW_SHEET_COLUMNS, SEARCHES_SHEET_COLUMNS, STEP_SPECS, businessColumnsOf,
  linkFormulasOf, matchesWhere,
} from '../lib/local/spec';
import type { LocalInput } from '../lib/local/input';
import { createTable } from './table-crud';
import { appendRows } from './rows-write';
import { createView } from './views';
import { buildLocalRuns, type LocalRuns, type OneAnswerStep } from './local-steps';
import { writeFormulas, writeListColumn, writeStepColumn } from './social-write';
import type { RunFail } from './run-shared';

export interface LocalTable {
  id: string; tableId: string; tableName: string; searchesSheetId: string; businessesSheetId: string;
  reviewsSheetId: string | null; areas: number;
}

function freeTableName(userId: string, input: LocalInput): string {
  const base = localTableBase(input.business, input.areas, MAX_TABLE_NAME_LENGTH - 4);
  const taken = db.prepare('SELECT 1 FROM tables WHERE user_id = ? AND name = ? AND trash_id IS NULL LIMIT 1');
  let name = base;
  for (let n = 2; taken.get(userId, name); n++) name = `${base} ${n}`;
  return name;
}

function newSheet(tableId: string, userId: string, name: string, after: string, columns: string[]): string {
  const made = createSheetTxn(tableId, userId, name, after, { seed: false });
  if (!made.ok) throw new Error(`The ${name} sheet could not be made.`);
  appendColumnsToOrder(made.sheetId, userId, columns);
  return made.sheetId;
}

function describe(sheetId: string, userId: string, words: string, columns: string[], each = COLUMN_WORDS): void {
  db.prepare('UPDATE sheets SET description = ? WHERE id = ? AND user_id = ?').run(words, sheetId, userId);
  for (const c of columns) if (each[c]) writeColumnDescription(sheetId, userId, c, each[c]);
}

// The one-answer steps in the order Run columns shows them (Contacts first: the others read what it finds).
const ONE_ANSWER: OneAnswerStep[] = ['contacts', 'facebook', 'instagram', 'meta_ads', 'maps_rank'];

function makeTable(userId: string, input: LocalInput, runs: LocalRuns, columns: string[]):
  Omit<LocalTable, 'areas'> | RunFail {
  return db.transaction((): Omit<LocalTable, 'areas'> | RunFail => {
    const made = withoutChangeLog(() => createTable(userId, freeTableName(userId, input)));
    if ('fail' in made) return { fail: 'bad_request', message: made.message };
    const { id: tableId, name: tableName, sheetId: searches } = made.ok;
    logSheetChange(searches, userId, 'local_created', `Made the local business table for "${input.business}" in `
      + `${input.areas.join('; ')}`, { detail: { business: input.business, areas: input.areas,
      country: input.country, steps: input.steps } });
    db.prepare('UPDATE sheets SET name = ? WHERE id = ? AND user_id = ?').run(LOCAL_SHEETS.searches, searches, userId);
    appendColumnsToOrder(searches, userId, SEARCHES_SHEET_COLUMNS);
    describe(searches, userId, SHEET_WORDS.searches, SEARCHES_SHEET_COLUMNS, SEARCH_COLUMN_WORDS);
    const rows = appendRows(searches, userId, input.areas.map(a => ({ [Q.search]: input.business, [Q.area]: a })));
    if ('fail' in rows) throw new Error(`The areas didn't go in: ${rows.fail}`);

    const businesses = newSheet(tableId, userId, LOCAL_SHEETS.businesses, searches, columns);
    describe(businesses, userId, SHEET_WORDS.businesses, columns);
    const reviews = runs.reviews
      ? newSheet(tableId, userId, LOCAL_SHEETS.reviews, businesses, REVIEW_SHEET_COLUMNS) : null;
    if (reviews) describe(reviews, userId, SHEET_WORDS.reviews, REVIEW_SHEET_COLUMNS, REVIEW_COLUMN_WORDS);

    writeListColumn(userId, searches, businesses, runs.search, 'The Google Maps search');
    writeFormulas(userId, businesses, [{ column: B.domain, formula: DOMAIN_FORMULA }, ...linkFormulasOf(input.steps)]);
    for (const step of ONE_ANSWER) {
      const run = runs.steps[step];
      if (run) writeStepColumn(userId, businesses, run, STEP_SPECS[step].column);
    }
    if (runs.reviews) writeListColumn(userId, businesses, reviews!, runs.reviews, 'Google reviews');
    const where = matchesWhere(input);
    if (where.length > 0) {
      const view = withoutChangeLog(() => createView(businesses, userId, { name: MATCHES_VIEW, where, activate: true,
        description: 'The businesses that pass the table\'s filters: run the research steps on these.' }));
      if ('fail' in view) throw new Error(`The ${MATCHES_VIEW} view: ${view.message}`);
    }

    const id = uuidv4();
    db.prepare(`INSERT INTO local_businesses (id, user_id, table_id, searches_sheet_id, businesses_sheet_id,
        reviews_sheet_id, business, country, steps, no_website, min_rating, min_reviews)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, userId, tableId, searches, businesses, reviews, input.business, input.country,
        JSON.stringify(input.steps), input.noWebsite ? 1 : 0, input.minRating, input.minReviews);
    return {
      id, tableId, tableName, searchesSheetId: searches, businessesSheetId: businesses, reviewsSheetId: reviews,
    };
  }).immediate();
}

export async function createLocalTable(userId: string, input: LocalInput): Promise<{ ok: LocalTable } | RunFail> {
  const columns = businessColumnsOf(input.steps);
  if (columns.length > MAX_COLUMNS_PER_SHEET) {
    return { fail: 'bad_request', message: `This Cubex allows ${MAX_COLUMNS_PER_SHEET} columns per sheet, too few.` };
  }
  const runs = await buildLocalRuns(input, columns);
  if ('fail' in runs) return runs;
  let made: Omit<LocalTable, 'areas'> | RunFail;
  try {
    made = makeTable(userId, input, runs.ok, columns);
  } catch (err) {
    return { fail: 'bad_request', message: (err as Error).message };
  }
  if ('fail' in made) return made;
  return { ok: { ...made, areas: input.areas.length } };
}

