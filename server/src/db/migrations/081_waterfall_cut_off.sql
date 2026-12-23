-- What a waterfall run's limit counts besides what was billed, in micro-USD
-- (services/waterfall-ai-out.ts), as an AI run's does (migration 052):
--   http_runs.ai_cut_off_micro: the most of each AI step's call cut off before
--     its answer came back (it may still be billed, with no cost Cubex saw),
--     counted as spent for the rest of the run, across resumes and restarts;
--   enrich_holds.ai_out_micro: the most of the AI calls a worker has out right
--     now. ai_hold_micro holds a row's AI part from its start, also while its
--     other steps run; only calls really sent count once a restart cuts them
--     off (lib/orphan-runs.ts).
ALTER TABLE http_runs ADD COLUMN ai_cut_off_micro INTEGER NOT NULL DEFAULT 0;
ALTER TABLE enrich_holds ADD COLUMN ai_out_micro INTEGER NOT NULL DEFAULT 0;
