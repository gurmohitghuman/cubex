// A local business table's record (local_businesses, migration 079): reading
// it, and the view the app, /api/v1 and MCP show. A table in the trash reads
// as gone, as every other reader of a table does.
import { db } from '../lib/db';
import type { LocalMode, LocalStep } from '../lib/local/names';

export interface LocalRecord {
  id: string; user_id: string; table_id: string; searches_sheet_id: string; businesses_sheet_id: string | null;
  reviews_sheet_id: string | null; business: string; country: string; steps: string; no_website: number;
  min_rating: number | null; min_reviews: number | null; created_at: string; mode: LocalMode; category: string | null;
}

// mode: how it finds businesses (migration 080); category: a city table's Google Maps category.
export interface LocalView {
  id: string; table_id: string; mode: LocalMode; business: string; category: string | null; country: string;
  searches_sheet_id: string;
  businesses_sheet_id: string | null; reviews_sheet_id: string | null; steps: LocalStep[];
  filters: { no_website: boolean; min_rating: number | null; min_reviews: number | null };
  created_at: string;
}

const OF_SHEET = 'r.searches_sheet_id = ? OR r.businesses_sheet_id = ? OR r.reviews_sheet_id = ?';
// +r.user_id: the sheet ids pick the row (one index each, migration 079); on a one-account install the user index
// holds every row, and the planner would walk it on every sheet page load.

// A table's record by its id, or by the id of one of its sheets (what get_workspace (all_tables) shows, so an agent
// that didn't keep the id finds it again); not one in the trash.
export const loadLocal = (userId: string, id: string): LocalRecord | undefined =>
  db.prepare(`SELECT r.* FROM local_businesses r JOIN tables t ON t.id = r.table_id AND t.user_id = r.user_id
    WHERE +r.user_id = ? AND t.trash_id IS NULL AND (r.id = ? OR ${OF_SHEET}) ORDER BY r.created_at LIMIT 1`)
    .get(userId, id, id, id, id) as LocalRecord | undefined;

// The record a sheet belongs to (Searches, Businesses or Reviews), for the app's banner above the grid.
export const localForSheet = (userId: string, sheetId: string): LocalRecord | undefined =>
  db.prepare(`SELECT r.* FROM local_businesses r WHERE +r.user_id = ? AND (${OF_SHEET})
    ORDER BY r.created_at LIMIT 1`).get(userId, sheetId, sheetId, sheetId) as LocalRecord | undefined;

export function localView(r: LocalRecord): LocalView {
  return {
    id: r.id, table_id: r.table_id, mode: r.mode, business: r.business, category: r.category, country: r.country,
    searches_sheet_id: r.searches_sheet_id, businesses_sheet_id: r.businesses_sheet_id,
    reviews_sheet_id: r.reviews_sheet_id, steps: JSON.parse(r.steps),
    filters: { no_website: r.no_website === 1, min_rating: r.min_rating, min_reviews: r.min_reviews },
    created_at: r.created_at,
  };
}

// The view the app's banner gets: with the table's sheets in the trash, so it links only to live ones.
export function localBannerView(userId: string, r: LocalRecord): LocalView & { in_trash: string[] } {
  const ids = [r.searches_sheet_id, r.businesses_sheet_id, r.reviews_sheet_id].filter((id): id is string => !!id);
  const gone = db.prepare(`SELECT id FROM sheets WHERE id IN (SELECT value FROM json_each(?)) AND user_id = ?
    AND trash_id IS NOT NULL`).pluck().all(JSON.stringify(ids), userId) as string[];
  return { ...localView(r), in_trash: gone };
}
