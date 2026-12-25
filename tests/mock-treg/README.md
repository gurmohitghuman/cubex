# Mock treg

A stand-in for [treg.to](https://treg.to), so enrichment specs never reach the real treg or spend
money. `scripts/e2e-harness.mjs` starts it on port 3098 (`E2E_TREG_PORT`), points the server at it
with `TREG_BASE_URL`, and gives specs its address as `E2E_TREG` (see `tests/e2e/helpers-treg.ts`).

Run it by hand to point a preview at it:

```
node tests/mock-treg/server.mjs 3096
TREG_BASE_URL=http://127.0.0.1:3096 ... node server/dist/index.js
```

## What it answers

- Account reads: `GET /usage/me`, `/auth/me`, `/orgs/7/balance`.
- The public catalog: `/catalog/search` (a plain word match), `/catalog/endpoints/{id}` and
  `/catalog/platforms`.
- `GET /catalog/endpoints/{id}/access`. For a waterfall it plans for the tool's own example input
  only, as treg does, so providers that need other inputs are left out of the plan.
- `/call/...` and `/calls/{id}/result`: tool calls (calls.mjs), with failure scenarios steered
  through `/__mock/state`.

Keys: anything starting `treg_mock_` is a team key. `treg_mock_personal…` is a personal login
token (400 "choose an org"), `treg_mock_setup…` a team that hasn't finished setup. Anything else is
refused (401).

## Control routes

- `GET /__mock/state` and `POST /__mock/state` with any of `balanceMicro`, `holdsMicro`,
  `ownKeys` (provider slugs the team has its own key for), `freeProviders` (free public routes),
  `down` (drop every connection, like an unreachable treg), and for tool calls `scenario`,
  `delayMs`, `hold` (no call answers until it is false again), `findMisses`, `sameEmail`, `verifiedDomains`, `verdicts` (see calls.mjs and
  answers.mjs), `listSizes` (list jobs answer each provider's own row shape, at most `limit` rows,
  and a search mentioning a listed word at most that many, 0 for an answer with an empty list: lists.mjs), `badDomains` (a call whose request mentions one answers treg's 400
  `catalog_parameter_invalid`, so its row fails) and `bigRawDomains` (a hit whose request mentions one
  carries a long `raw.sources` list, about 30 KB, so Cubex keeps only part of it), and `aiQuiet` (AI engine ids
  whose answers cite no sources) and `aiAlsoNames` (`{engine: brand}`: that engine's answer names the brand too),
  and for job searches (jobs.mjs) `jobsNew` (`{word: n}`: a search whose title has the word finds n new roles
  first), `jobsOverfill` (that many roles past the request's `limit`, as a provider answering more than asked) and
  `jobCounts` (`{word: n}`: the free count for a title with the word; 120 by default; a count sent filters
  answers the share of the search's roles that pass them) and `jobCountRefuses` (fields a count answers 422 for).
  `hirebase.jobs.search` called directly applies the filters to the same roles and bills each role. The AI engines (cloro's scrapers, treg's Perplexity job) answer from the question
  with made-up brands and generic sites (ai-search.mjs), so specs can check which brands an answer names.
- Tools that answer later (async-jobs.mjs, `mapsdata.web.scrape.job.start`, `.status`, `.results`), shaped after
  two paid checks of 2026-12-02: the start answers 202 with a queued job, charges its hold (total_limit leads at
  $0.0019) and sends the async descriptor in `X-Treg-Async`; the status tool runs it to its end after `asyncPolls`
  checks (default 1), ending as `asyncOutcome` (`completed`, `failed`, or `cancelled`, which is billed); the
  results tool answers a signed link under `asyncFileBase` (`asyncFilePath`, default `/maps/<job id>.csv`; a
  spec's receiver serves it, and `leadsCsv(n)` in leads-csv.mjs writes the file with the real columns). The job
  finds `asyncEmails` leads with an email (default 5). At its end the hold is settled to the leads with an email it
  delivered (a negative billing entry with `settle: true`) or released, and `GET /calls/<start call id>` (the call
  record) answers `async_task` (`pending` for the first `asyncSettlePending` reads); an unknown call id is a 404.
- A tool that answers later with its results inline (async-tasks.mjs, `cloro.ai-search.chatgpt.scrape.task` and
  `cloro.ai-search.task.status`, from the catalog entry): the start holds the price's most (its fallback of 13
  credits at $0.002 for 5, 5200 micro) and answers 402 `route_max_cost` when `X-Treg-Route-Max-Cost` is under it,
  as treg did in a paid check of 2026-12-02; the status tool ends the task after `taskPolls` checks (default 1) as
  `taskOutcome` (`COMPLETED`, with a made-up answer under `response`, or `FAILED`, which is free), settling the hold
  to the 5 credits charged, and `GET /calls/<start call id>` answers its `async_task`.
- `GET /__mock/billing`: every charge, by Idempotency-Key. `GET /__mock/state` also has
  `inFlightCount`, the calls still being answered: a spec that stops a run waits for 0 before
  checking the bill, so a late charge never lands in the next spec's log.
- `POST /__mock/reset`: back to the defaults ($1.00, no own keys) with an empty request log.
- `GET /__mock/requests`: what Cubex called. Header names and values are kept, except the key,
  which is only marked as sent.
- `GET /__mock/providers`: each provider a routed call asked, as `{toolId, provider}`. A provider
  the call excluded, or one past its max cost, was never asked, so it isn't listed.

## Fixtures

Captured from the live treg on 2026-10-07 with a team key. The paid calls cost $0.0133 in total,
and the balance moved by exactly the sum of the `X-Treg-Cost-Micro` headers. Everything personal was
replaced: people are fictional (Ada Lovelace, Grace Hopper), domains are `.example`, call ids are
`c0ffee…`, the team is `acme` (id 7), and the key never left the capture script.

- `catalog/`: tool details for the Popular jobs and a few single tools, slimmed to the fields Cubex
  reads (raw field names kept), and search rows for common words. The people in treg's examples are
  swapped for fictional ones too: keep real people's data out of this repo.
  The job search and its two free counts (`treg.companies.jobs.search`, `hirebase.jobs.search.count`,
  `jobspipe.jobs.search.count`) are from treg's catalog of 2026-11-17; jobs.mjs answers each provider's own job
  row shape with five made-up companies, one of them giving no domain from the sixth role on.
  `findymail.search.employees` (a company's people by job title) is from treg's public catalog of 2026-11-27;
  people-titles.mjs answers one made-up person per title asked, named after the website, and none (free) for a
  website naming "nobody".
  The three `mapsdata.web.scrape.job.*` tools (a job that answers later) are from treg's public catalog of
  2026-12-02, slimmed; their example links point at files.example.com. The two `cloro.ai-search.*task*` tools are
  from the same catalog, slimmed, with made-up example answers, and so are the two `apollo.people.phone.validate*`
  tools: their async block's `pending_response` (the status tool answers 404 with error_code result_pending while
  the check runs) is what the unit tests read; the mock lists them but doesn't run them.
  The local business tools (Crawl4AI's Maps search, company lookup, Facebook, Instagram, Meta ads and Maps
  reviews, Local Falcon's Maps rank, and treg's routed Maps search and reviews) are from treg's public catalog of
  2026-12-02. local.mjs answers the Maps search with four made-up businesses an area plus one every area shares,
  the company lookup with a made-up email and socials (a domain with "unknown" in it: its 404, relayed, free),
  and the reviews with three a place. MapsData's free category check, category search and city search dry run
  (catalog of 2026-12-03) are answered by maps-free.mjs from short made-up lists of categories and cities, as
  treg answered them: any capitals, no plurals, an unknown city dropped, 400 missing_location when none is left.
- `access/`, `account/`: as treg answered.
- `calls/`: one live answer each (status, `X-Treg-*` headers, body), with a `note` on what it
  shows: a hit, its free replay, a repeat lookup at 10% (treg's archive), a miss, a capped miss,
  the 402s (`route_max_cost`, `insufficient_balance`), a reused key, verify verdicts, a list, single
  tools, and refusals. `tests/unit/treg-live-fixtures.test.ts` checks Cubex's reading of each.
