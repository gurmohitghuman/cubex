---
name: fix-failed-rows
description: "Find the rows where an AI, HTTP API, enrichment or waterfall run failed in a Cubex sheet, work out why, fix the cause and rerun only those rows. Use it whenever cells show an error, a run finished with failures, or the user asks why some rows are blank, missing or wrong, or wants to retry failed rows."
---

# Find and fix failed rows

## 1. Find them

- `get_sheet` with `include_counts: true`: `counts.errors` per column shows where the failures are. `column_details` says which run fills each column: the main column's `fill.run_id` and `run_status`, and `filled_by` on an output column.
- Count: `read_rows` with `where: [{"operator": "has_error"}]` and `return_mode: "count"`. Leave `column` out to match any run column, or name one.
- Read them with their reasons: the same `where`, `include_status: true`, and `columns` limited to the run columns and their inputs. Each run cell comes back as `{status, value, error}`, so you never parse ❌ yourself.
- A wrong JSONPath isn't an error: the API answered, the path matched nothing, and that column's cells read "⏭️ No data". Find those rows with `where: [{"column": "<that column>", "operator": "contains", "value": "⏭️ No data"}]` and keep their row ids for step 3.
- Other run states for `where`: `not_run`, `condition_not_met` (kept out by "Only run if"), `running`, `has_result`.

## 2. Find the cause

`get_run` (action `results`) with the run's `run_type` (`ai`, `http`, `enrichment` or `waterfall`), its `run_id` and `status_filter: "failed"` lists each failed row's error. Group them and look at the most common:

- **Bad or missing input**: the prompt or request reads a cell that is empty or malformed. Fix the cells (`change_rows` with `action: "update"`, or a free `clean_column`), or keep those rows out with `run_if`.
- **Rate limits or timeouts** ("429", "Rate limited", "timed out"): rerun with a lower `concurrency` (not on a waterfall, which refuses it).
- **The setup is wrong** (a prompt that confuses the model, a wrong URL or JSONPath): test the corrected setup first without paying for the sheet: `preview_rows` for AI shows a few real outputs and writes nothing; `estimate_only` checks an HTTP request. Then save it as the column's setup without running anything: the tool that made the column, with `save_only: true` (and `add_to_column: true` for an enrichment or a waterfall). It replaces the whole setup, so send the parts you aren't changing too, `run_if` above all (`get_sheet`'s `column_details` shows them): without its rule, a later run takes the rows it kept out. It answers a `run_id`: rerun the failed rows with that one in step 3. An AI column that fills several columns from one answer can't be changed this way: it needs new columns.
- **Money or keys** (no credits, a missing or invalid key, a spend limit, the daily limit): tell the user. `get_account` (action `balances`) shows what is left; `get_run` (action `status`) shows `error_message`, and `enrichment.pause_reason` for an enrichment.

API keys never go through the chat. The user saves a key in Cubex (Settings, Enrichment, External service keys) and a request names it as `{{key_name}}`, for example `Authorization: Bearer {{people_api_key}}`. Using a saved key needs a token with the `secrets` scope. Never ask the user to paste a key, and never put one in a request, a prompt or a file.

## 3. Rerun only those rows

A rerun calls the AI, the API or the enrichment again for each row, and costs again. Tell the user how many rows and roughly what it costs, and wait for a yes.

- `control_run` with `action: "rerun"`, the `run_type`, the `run_id` and `mode: "errored"` (only ❌ rows, for every run type). `mode: "missing"` also takes blank rows and rows a rule kept out and, on an enrichment or a waterfall, every other ⏭️ row, "Not found" included, which can be billed again. Rows a stopped run never reached are blank: `mode: "empty"` takes those, with every other row not run yet and the ones a rule kept out. For any other set, such as the "⏭️ No data" rows, pass exact `row_ids` from step 1.
- AI, enrichment and waterfall reruns take `spend_limit_usd`. On AI, HTTP API and enrichment reruns a lower `concurrency` helps with 429s.
- Follow it with `get_run` (action `status`) (`wait_seconds` up to 25) until it is done, then check its `failed_rows`.

## 4. Report

How many rows failed and why, what you changed, how many are fixed now (a `has_error` count again), and what is left that needs the user.
