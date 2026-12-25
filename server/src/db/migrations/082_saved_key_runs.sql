-- http_runs.saved_keys_used: whether the run's requests used a saved API key, kept with the run, so renaming or
-- deleting the key later doesn't open its stored answers to a token without 'secrets' (services/run-saved-keys.ts).
--   1: they did (its request named one when it started, or a row read one since);
--   0: no;
--   NULL: a run from before this column. Worked out once in the background (services/saved-keys-old-runs.ts);
--     until then it counts as 1.
ALTER TABLE http_runs ADD COLUMN saved_keys_used INTEGER;
-- The runs that may have used one: a column's (before a column is made from its answers), and the old ones to work out.
CREATE INDEX idx_http_runs_saved_keys ON http_runs(sheet_id, master_column_name, saved_keys_used)
  WHERE saved_keys_used IS NOT 0;
