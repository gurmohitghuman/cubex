-- A local business table (services/local-create.ts): a table made from a kind
-- of business, one or more areas and a country, with a Searches sheet (one row
-- per area) whose list column (set up and not run) adds the businesses Google
-- Maps finds to Businesses, keeping the ones found before (enrichment_list_seen,
-- migration 061), the research steps the person chose set up on Businesses and
-- not run, and a Reviews sheet when reviews are picked. This row holds what the
-- table was made from, so the app's banner, get and Find businesses know it.
CREATE TABLE local_businesses (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  searches_sheet_id TEXT NOT NULL REFERENCES sheets(id) ON DELETE CASCADE,
  businesses_sheet_id TEXT REFERENCES sheets(id) ON DELETE SET NULL,
  reviews_sheet_id TEXT REFERENCES sheets(id) ON DELETE SET NULL,
  business TEXT NOT NULL,               -- what kind of business, as searched ("plumbers")
  country TEXT NOT NULL,                -- two letters ("AU")
  steps TEXT NOT NULL,                  -- JSON array: the steps set up (contacts, facebook, ...)
  no_website INTEGER NOT NULL DEFAULT 0, -- the Matches view's filters (0 / null: none)
  min_rating REAL,
  min_reviews INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX idx_local_businesses_searches ON local_businesses(searches_sheet_id);
-- Every sheet page load asks which table a sheet belongs to (Searches, Businesses or Reviews): one index each.
CREATE INDEX idx_local_businesses_businesses ON local_businesses(businesses_sheet_id);
CREATE INDEX idx_local_businesses_reviews ON local_businesses(reviews_sheet_id);
CREATE INDEX idx_local_businesses_user ON local_businesses(user_id, table_id);
