-- treg jobs that answer later (async): one per job a row's run started (services/enrich-async-*.ts). Written in
-- the transaction that records the start's charge (services/enrich-ledger.ts recordCall), so a job treg holds money
-- for is never lost: a restart, a resumed run or a rerun of the same request picks the same job up instead of
-- starting (and paying for) another, and the settle sweep (services/enrich-async-sweep.ts) corrects its hold to
-- the settled charge even when no run follows it to the end. Times in epoch ms. state: running (asked now and
-- then), done (ended, results not added yet), failed (ended with nothing to add; the row says why, or a
-- waterfall's job Cubex only settles: outcome 'routed'), delivered (results written).
CREATE TABLE enrichment_async_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sheet_id TEXT NOT NULL,
  row_id TEXT NOT NULL,
  run_id TEXT NOT NULL,                 -- the run following it now (a later run of the same request takes it over)
  start_run_id TEXT NOT NULL,           -- the run whose spend counted the hold (the settled charge corrects it)
  access_token_id TEXT,                 -- the token that run counted the hold for then (a resume can change it)
  status_column TEXT,
  tool_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,            -- the start request's (lib/enrich-request.ts requestFingerprint, 32 chars)
  idempotency_key TEXT NOT NULL,
  start_call_id TEXT,                   -- the start's X-Treg-Call-Id: treg's call record tells its settled charge
  job_id TEXT NOT NULL,
  reserved_micro INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'done', 'failed', 'delivered')),
  outcome TEXT,                         -- success, billed_failure, failure, expired, gone or routed, once ended
  provider_status TEXT,                 -- the last status word the provider gave
  settled_micro INTEGER,                -- the final charge once treg settled it; NULL until then
  checks INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,    -- status checks (or results asks) in a row that got no readable answer
  answer_json TEXT,                     -- the last status answer, signed links cut, capped (never the cells' source)
  started_at INTEGER NOT NULL,
  next_check_at INTEGER NOT NULL,
  ended_at INTEGER,
  error_message TEXT,
  settle_check_at INTEGER NOT NULL,     -- when the settle sweep asks treg's call record next (set at the start)
  settle_checks INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- A replay of the same start (same key, same job) finds its record; a second job under one key gets its own.
CREATE UNIQUE INDEX idx_eaj_key ON enrichment_async_jobs(user_id, idempotency_key, job_id);
CREATE INDEX idx_eaj_row ON enrichment_async_jobs(row_id, tool_id, fingerprint, user_id, state);
CREATE INDEX idx_eaj_run ON enrichment_async_jobs(run_id, state, user_id);
CREATE INDEX idx_eaj_sheet ON enrichment_async_jobs(sheet_id, tool_id, state, user_id);
-- The settle sweep's asks: due records, those of jobs that ended first (services/enrich-async-sweep.ts).
CREATE INDEX idx_eaj_settle ON enrichment_async_jobs(settle_check_at, started_at) WHERE settled_micro IS NULL;
CREATE INDEX idx_eaj_settle_ended ON enrichment_async_jobs(settle_check_at)
  WHERE settled_micro IS NULL AND state <> 'running';
-- The sweep's prune: settled records, oldest first.
CREATE INDEX idx_eaj_prune ON enrichment_async_jobs(started_at) WHERE settled_micro IS NOT NULL;

-- A job's settled charge below its hold gives the access token that counted the hold the difference back (the one
-- the starting run was done for then, kept on the record: a run resumed by another token moves its usage record
-- to that one, migration 045). token_spend only adds rises on its own (migration 042: a deletion, a purge or an
-- undo never gives spend back), but here treg never charged the difference: the hold was counted while the job
-- ran. settled_micro is set once, only while still NULL (services/enrich-async-settle.ts), so this fires once.
CREATE TRIGGER token_spend_async_settle AFTER UPDATE OF settled_micro ON enrichment_async_jobs
WHEN OLD.settled_micro IS NULL AND NEW.settled_micro IS NOT NULL AND NEW.settled_micro < NEW.reserved_micro
  AND NEW.access_token_id IS NOT NULL BEGIN
  UPDATE token_spend SET enrich_micro = MAX(0, enrich_micro - (NEW.reserved_micro - NEW.settled_micro))
  WHERE access_token_id = NEW.access_token_id AND user_id = NEW.user_id;
END;

-- A job's results file is journaled in parts (services/enrich-async-journal.ts): each part names its job, the read
-- that staged it (while staged: two workers of one run, or two runs, can read the same job's file at once, and
-- each drops or releases only its own parts) and, once released, the file's whole count. Never a JSON read.
ALTER TABLE enrichment_list_items ADD COLUMN async_job_id TEXT;
ALTER TABLE enrichment_list_items ADD COLUMN async_read TEXT;
ALTER TABLE enrichment_list_items ADD COLUMN part_total INTEGER;
CREATE INDEX idx_eli_async_read ON enrichment_list_items(async_read, status, wait_reason)
  WHERE async_read IS NOT NULL;
