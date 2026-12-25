// Over 200 lines: one entry per release with changes for agents, newest first; shipped ones stay as they were.
// What changed for agents, release by release: tools added, changed, removed or renamed, and changes to the
// server's answers. Agents read it three ways (services/version-changes.ts): the server instructions name
// the running release and what changed in it, get_version with since lists every release after a version,
// and a call to a removed or renamed tool says what replaced it.
//
// A change to a tool's name or input schema needs a line here, under the release it will ship in (the next
// one after the latest tag, or the next patch after it once its tool list is recorded, just before its cut;
// rename it if that release gets another number). tests/unit/mcp-tool-list.test.ts
// compares the tools with the list recorded for the last release with lines (tests/unit/mcp-tool-list.json)
// and fails on a change without a line. A change agents should know about that the schema doesn't show (a
// new field in an answer, a new refusal) gets a line too. Write each line for an agent: what it calls now,
// and what it does differently. A release's lines stay as it shipped them: the test (where the tags are)
// and scripts/release.sh cut refuse an edit to them. v0.8.13 shipped before this file: its lines are
// history, checked against its tools when its list was recorded.

export type ChangeKind = 'added' | 'changed' | 'removed' | 'renamed' | 'server';

export interface AgentChange {
  change: ChangeKind;
  // The tools it is about. renamed: the one old name. server: none (serverInfo, the instructions).
  tools?: string[];
  // renamed (required) and removed (when something takes its place): the tool to call instead.
  replaced_by?: string;
  // One short line: the server instructions show it for the running release.
  summary: string;
  // What an agent does about it, when the summary doesn't say. get_version's since shows it.
  details?: string;
}

export interface ReleaseChanges {
  version: string;
  changes: AgentChange[];
}

// The first list recorded: changes are listed for the releases after this one.
export const CHANGES_RECORDED_AFTER = 'v0.8.12';

// Newest first.
export const AGENT_CHANGES: ReleaseChanges[] = [
  {
    version: 'v0.8.62',
    changes: [
      {
        change: 'server',
        summary: "What a request with a saved API key got needs the 'secrets' scope everywhere, also after the key is "
          + 'renamed or deleted.',
        details: "Without it, include_answers and stored_answers' add_column are refused, and a waterfall's trace or "
          + "dry run leaves out what such a step got that is in no cell. Cells read as before. Ask the user for a "
          + "token with 'secrets'.",
      },
    ],
  },
  {
    version: 'v0.8.61',
    changes: [
      {
        change: 'server',
        summary: 'A call with too many wrong values to list (from about 150, depending on the field) is refused with the '
          + 'first five named.',
        details: 'Every value of a list is checked: fix them all (often one wrong type for the whole list), not only '
          + 'the ones named.',
      },
    ],
  },
  {
    version: 'v0.8.60',
    changes: [
      {
        change: 'changed',
        tools: ['waterfall_column', 'get_run', 'control_run'],
        summary: 'A waterfall\'s run limit and spent now count what the person\'s own AI provider key was billed, '
          + 'and AI calls cut off before they answered.',
        details: 'get_run (action status) gives spent.cut_off_usd, the most of those calls, and resume_least_usd, the '
          + 'least spend_limit_usd a resume takes (a lower one is refused). They don\'t use up a default limit.',
      },
      {
        change: 'changed',
        tools: ['run_ai_column', 'waterfall_column', 'control_run'],
        summary: 'After a server restart, the AI calls that were out count at their most toward a limit set for the '
          + 'run.',
      },
      {
        change: 'changed',
        tools: ['apply_setup', 'run_columns', 'run_enrichment', 'manage_run_schedule'],
        summary: 'Something with no known price now keeps to max_cost_usd or spend_limit_usd: it stops once what was '
          + 'billed reaches it, instead of running without a limit.',
        details: 'An enrichment is held to what treg charges, not the provider\'s own bill. In a setup or column run, '
          + 'such a step starts once the priced ones beside it are done, on what they left.',
      },
    ],
  },
  {
    version: 'v0.8.58',
    changes: [
      {
        change: 'changed',
        tools: ['run_ai_column', 'apply_setup', 'run_columns', 'manage_run_schedule', 'file_link'],
        summary: 'max_cost_usd is now the most a run spends: a start whose estimate could cost more starts and pauses '
          + 'where the ceiling runs out, instead of being refused.',
        details: 'It is refused only when it can\'t hold one row of what runs first, or something has no known price '
          + 'unless allow_unpriced. Estimates add ceiling_note when it may pause; over_ceiling means a start would be '
          + 'refused.',
      },
      {
        change: 'changed',
        tools: ['run_enrichment'],
        summary: 'run_enrichment with items starts even when it could pass max_cost_usd, the daily limit, the treg '
          + 'balance or the token\'s cap, and pauses where one runs out, instead of being refused.',
        details: 'get_run (action status) says why and how many items are left, and control_run resumes it. It is '
          + 'refused only for a tool with no known price (unless allow_unpriced) or a max_cost_usd under one item\'s '
          + 'most.',
      },
      {
        change: 'changed',
        tools: ['apply_setup', 'run_columns', 'control_run', 'get_run', 'manage_run_schedule'],
        summary: 'A setup or column run whose step\'s run pauses itself (at its share of max_cost_usd, a limit or a '
          + 'cap) now pauses too, its error_message saying why.',
        details: 'Resuming one whose step is at its spend limit is refused, saying what to do. Estimates give an '
          + 'enrichment or waterfall column\'s max_per_row_usd. A schedule\'s firing stops the one before it if that '
          + 'paused itself; one paused by hand stays.',
      },
      {
        change: 'changed',
        tools: ['run_enrichment', 'waterfall_column'],
        summary: 'provider_order is now the list of the only providers a waterfall asks, in that order: a provider '
          + 'not in it is never asked. Without it, every provider the tool lists when the column first runs.',
        details: 'The column keeps its list for reruns, auto-run, run_columns and setups, so a provider treg adds '
          + 'later is asked only once you add it. To put some first and still ask the rest, list them all.',
      },
      {
        change: 'changed',
        tools: ['waterfall_column'],
        summary: 'Steps and email checks also take providers, their provider list (null: every provider), and '
          + 'describe gives back provider_order and providers as the step holds them.',
        details: 'Send a described setup back as it is and it asks the same providers. To change the list, change '
          + 'provider_order and leave providers out.',
      },
      {
        change: 'changed',
        tools: ['manage_sheet'],
        summary: 'Each sheet in its sheets list also has runs_going and runs_paused: how many of that sheet\'s runs '
          + '(AI, HTTP API, enrichment and waterfall) are going now and how many are paused.',
      },
    ],
  },
  {
    version: 'v0.8.57',
    changes: [
      {
        change: 'changed',
        tools: ['get_tool_guide'],
        summary: 'get_tool_guide with skill gives the steps for a common job: onboard, enrich-with-cost-control, '
          + 'clean-and-dedupe, fix-failed-rows, trace-a-value and check-limits, the same skills the agent plugin '
          + 'installs.',
        details: 'Load the one that fits before you start the job, such as enrich-with-cost-control before a paid '
          + 'run. Without tool or skill, the answer lists the skills too, each with when to use it.',
      },
    ],
  },
  {
    version: 'v0.8.56',
    changes: [
      {
        change: 'changed',
        tools: ['run_http_enrichment', 'waterfall_column'],
        summary: 'HTTP API requests send User-Agent: Cubex (+https://github.com/gurmohitghuman/cubex) when the '
          + 'request sets no User-Agent header, so APIs that refuse a request without one (GitHub\'s) now answer.',
        details: 'A User-Agent header in the request, in any letter case, is sent in its place: set one when an API '
          + 'asks for your app name or a contact address in it.',
      },
      {
        change: 'changed',
        tools: ['run_ai_column'],
        summary: 'run_ai_column with output_columns that an AI column already fills is refused naming that column, '
          + 'with the run_columns call that runs it on the rows it hasn\'t run yet.',
        details: 'To run an AI column again on more rows, call run_columns (mode "empty") on its status column '
          + 'rather than run_ai_column with the same columns.',
      },
    ],
  },
  {
    version: 'v0.8.55',
    changes: [
      {
        change: 'added',
        tools: ['local_businesses'],
        summary: 'local_businesses makes a table of the businesses Google Maps finds in one or more areas (up to 100 '
          + 'each), with research steps set up and not run; find_businesses searches (paid).',
        details: 'Steps: contacts, Facebook, Instagram, live Meta ads, Google reviews, Maps rank; run them with '
          + 'run_columns on Businesses. find_businesses is an estimate unless estimate_only is false, then needs its '
          + 'high_usd as max_cost_usd.',
      },
      {
        change: 'added',
        tools: ['local_businesses'],
        summary: 'local_businesses create with every_business true finds every business of a Google Maps category '
          + 'in each city instead (US, CA, GB, AU), paid per business with an email, the rest free.',
        details: 'Each area is "City, State"; category (else the business words, checked free) and most_per_city '
          + '(default 500) are optional. Its find_businesses searches only the cities on Searches not searched yet.',
      },
      {
        change: 'changed',
        tools: ['social_research'],
        summary: 'A Posts sheet\'s First seen is the day each post is added, whatever starts the search: a rerun, a '
          + 'schedule or auto-run of a search column writes it too, no longer an empty or older day.',
      },
      {
        change: 'server',
        summary: 'A tool whose treg catalog entry says its 404 means "no such record" (such as '
          + 'crawl4ai.companies.enrich) reads "⏭️ Not found" on a 404, free, no longer "❌ The provider '
          + 'answered 404".',
        details: 'From the next run of any column using such a tool, reruns, auto-run and schedules included; a run '
          + 'resumed after the update keeps ❌. Any other 404 still reads ❌, and treg\'s own 404s still fail the run.',
      },
      {
        change: 'server',
        summary: 'Estimate high ends now round up, never to the nearest, so max_cost_usd = high_usd + row_most_usd '
          + 'always covers the run (for run_ai_column, estimated_cost_usd.high + row_most_usd).',
        details: 'A max_cost_usd set to exactly an older high end, a run schedule\'s too, may now be refused: a high '
          + 'end can rise by up to $0.0001 (an AI run\'s by its last digit), so raise it that much.',
      },
      {
        change: 'server',
        summary: 'run_columns prices a column whose "Only run if" reads what another chosen column changes at most '
          + '(at_most: true): as if the rule passed on each row its mode picks, up to its own rows plus the earlier '
          + 'columns\' rows.',
        details: 'Before, it counted only the rows the rule passed on then, so a ceiling at high_usd paused it early. '
          + 'apply_setup counts every row such a step carrying a column on hasn\'t done, as it did for new steps.',
      },
      {
        change: 'server',
        summary: 'A table\'s run schedule whose max_cost_usd equals its sheets\' high_usd plus row_most_usd now covers '
          + 'every sheet: the last sheet was refused by a millionth of a dollar for each sheet before it.',
      },
      {
        change: 'changed',
        tools: ['find_enrichments', 'run_enrichment', 'get_run'],
        summary: 'Tools that start a job and answer later (such as mapsdata.web.scrape.job.start) now run in '
          + 'sheets: find_enrichments marks them answers_later, and get_run counts waiting_for_results (with a '
          + 'waiting_note).',
        details: 'A stopped or cancelled run leaves its jobs running: a rerun of the same row and inputs picks each '
          + 'up at no second charge, unless it was still running past gives_up_after_hours. A rerun after the '
          + 'results came starts and pays for a new job.',
      },
      {
        change: 'changed',
        tools: ['run_enrichment'],
        summary: 'run_enrichment takes results_inputs for a tool that answers later: the results tool\'s optional '
          + 'inputs, such as scope.',
        details: 'The input that sets the hold must be a fixed value, not a column, and list.results_per_row is '
          + 'refused for these tools. Limits count the hold at the start, the ledger the final charge.',
      },
      {
        change: 'changed',
        tools: ['find_enrichments', 'run_enrichment'],
        summary: 'A tool that answers later with its results in its answer fills the row as any tool does: a list is '
          + 'optional and adds_rows is false. One whose results come as a file still adds rows.',
      },
      {
        change: 'server',
        summary: 'A tool whose charge is settled by the usage the provider reports is held at the most one call can '
          + 'cost (its fallback or worst case), so the estimate\'s high and max_cost_per_row_usd cover treg\'s hold.',
        details: 'Before, a max per row of the list price was under that hold and treg turned every row down.',
      },
      {
        change: 'server',
        summary: 'A waterfall whose provider starts a job that answers later fails that row in plain words (it read '
          + 'as Not found), and asks no other provider after it.',
      },
    ],
  },
  {
    version: 'v0.8.50',
    changes: [
      {
        change: 'server',
        summary: 'run_ai_column\'s estimate notes when web_fetch is on but the columns its prompt names hold no '
          + 'website or link on the rows checked: it would open no page. Name that column, such as /Website.',
      },
      {
        change: 'changed',
        tools: ['hiring_signals'],
        summary: 'hiring_signals find_buyers takes catch_all_emails: true to also keep catch-all addresses (more '
          + 'buyers found, some emails may bounce); get answers buyer.catch_all_emails.',
        details: 'Off at first and kept as chosen; a new choice saves the email setup again (the write scope). '
          + 'With it on, a find also takes companies whose only email was a catch-all one, searched and paid for '
          + 'again (searched_again).',
      },
      {
        change: 'server',
        summary: 'An AI or HTTP API run pauses after one row on a rejected key, no credits or a gone model; after 5 '
          + 'provider failures in a row it first waits and goes on, up to 3 times, before it pauses.',
        details: 'get_run\'s pause_message says the waits it sat out, and for a gone model (OpenRouter\'s 404 "No '
          + 'endpoints found") to pick another model. Auto-run batches don\'t wait (they try again later).',
      },
      {
        change: 'server',
        summary: 'HTTP API columns follow redirects (301, 302, 303, 307, 308), up to 5, each one checked like the '
          + 'first; a 3xx used to fail the row.',
        details: 'Never https to http; to another host without the request\'s headers, and never with a body. A '
          + 'refused redirect fails the row and says why.',
      },
      {
        change: 'changed',
        tools: ['read_rows', 'file_link'],
        summary: 'read_rows (format csv) and file_link (download, csv) take raw: true, every cell exactly as it is, '
          + 'with no \' added before = + - @, for a file going into a CRM or sending tool.',
        details: 'Without raw the guard stays, for a file opened in Excel or Sheets. raw: true with json or jsonl '
          + 'is refused. A raw download is named "<sheet> (for import).csv".',
      },
      {
        change: 'changed',
        tools: ['waterfall_column'],
        summary: 'waterfall_column\'s ai steps take web_fetch: the model may read up to 3 pages a row, only on the '
          + 'sites in the inputs its prompt names (a /domain or URL input). get_sheet and describe show it.',
        details: 'The step\'s price and its most per row count those pages, their text and their fees.',
      },
      {
        change: 'server',
        summary: 'A waterfall_column AI step sends 8,000 output tokens at most, as an AI column does (it was 1,000, '
          + 'too few for a model that thinks before it answers), so its most per row and estimate_only\'s ceiling are '
          + 'higher.',
        details: 'A spend_limit_usd under one row\'s most is refused as before; raise it, or pick a cheaper model.',
      },
      {
        change: 'server',
        summary: 'run_ai_column with one output column keeps its system_prompt when web search or web fetch is on: '
          + 'the system prompt goes first, then a short note on using what the web tools bring back.',
        details: 'Before, a web run sent a fixed web message in its place, so rules or format written there were '
          + 'ignored. Runs with output_columns always kept it. Estimates and spend limits count the new message.',
      },
      {
        change: 'server',
        summary: 'run_ai_column with max_chars on a model that doesn\'t think first sends max_tokens max_chars x 2 + '
          + '256, not 8,000, so spend_limit_usd holds and row_most_usd shrink.',
        details: 'Without max_chars, models that think, routers, aliases and output_columns runs keep 8,000. With '
          + 'max_chars: 20 a row holds 296 output tokens, so a small limit runs rows.',
      },
      {
        change: 'server',
        summary: 'append_rows and change_rows (update) take a whole row\'s cells in one call: up to the sheet\'s '
          + 'column limit (200 by default) instead of 80.',
      },
      {
        change: 'server',
        summary: 'A tool billed per result whose catalog names its count input is priced at the results a call '
          + 'asks for (that input, else its default) instead of 20: run_enrichment\'s and apply_setup\'s estimates '
          + 'and default max_cost_per_row_usd follow it.',
        details: 'A count set from a column is priced at the tool\'s most. A max_cost_per_row_usd under what one call '
          + 'holds is refused when the count is known, as treg would turn down every row. Columns made before keep '
          + 'their most.',
      },
      {
        change: 'server',
        summary: 'hiring_signals open_roles counts by domain: the first run adds a "<website column> (domain)" clean '
          + 'column to your sheet, and each role\'s Domain is that cleaned domain.',
        details: 'A sheet searched on v0.8.48 has its roles\' Domain rewritten so, once. First seen is the day each '
          + 'role was found, and the count is looked up again after any run of the column that added roles.',
      },
    ],
  },
  {
    version: 'v0.8.48',
    changes: [
      {
        change: 'server',
        summary: 'Auto-dedupe takes rows with big cells out of a sheet a few at a time: what a call\'s own '
          + 'transaction has no room for is checked in the background within seconds, counted in '
          + 'auto_dedupe.checking_later.',
        details: 'A transfer_rows near its cap leaves less room, a move\'s rows counting twice. Auto-run waits for '
          + 'those checks, so a row about to go isn\'t paid for; read the rows again after a few seconds to see what '
          + 'stayed.',
      },
      {
        change: 'changed',
        tools: ['hiring_signals'],
        summary: 'hiring_signals takes action find_buyers: for each company on Companies without a buyer yet, the '
          + 'person it would buy through, found by job title (Buyer, Buyer title, Buyer LinkedIn) with a verified '
          + 'Buyer email.',
        details: 'Paid: an estimate by default (it changes nothing), then estimate_only false with its high_usd as '
          + 'max_cost_usd. The first run adds the columns (write scope too); buyer_titles defaults to ones from the '
          + 'roles. get answers buyer.',
      },
      {
        change: 'changed',
        tools: ['hiring_signals'],
        summary: 'hiring_signals has action "open_roles": the open roles at the companies on your own sheet '
          + '(sheet_id, website_column, roles), each into an Open roles sheet, and a column counting each '
          + 'company\'s roles.',
        details: 'Paid, as check: estimate_only (default true) answers high_usd and a free count, then send '
          + 'estimate_only false with max_cost_usd = high_usd. per_company caps roles per company (default 10). '
          + 'A later run adds only new roles.',
      },
    ],
  },
  {
    version: 'v0.8.47',
    changes: [
      {
        change: 'renamed',
        tools: ['update_cells'],
        replaced_by: 'change_rows',
        summary: 'update_cells is now change_rows with action "update": the same row_id and data, or sheet_id and '
          + 'updates, and idempotency_key.',
      },
      {
        change: 'renamed',
        tools: ['delete_rows'],
        replaced_by: 'change_rows',
        summary: 'delete_rows is now change_rows with action "delete": the same sheet_id and row_ids.',
      },
      {
        change: 'renamed',
        tools: ['add_column'],
        replaced_by: 'manage_column',
        summary: 'add_column is now manage_column with action "add": the same sheet_id, name and description.',
      },
      {
        change: 'renamed',
        tools: ['rename_column'],
        replaced_by: 'manage_column',
        summary: 'rename_column is now manage_column with action "rename": the same sheet_id, column and new_name.',
      },
      {
        change: 'renamed',
        tools: ['delete_column'],
        replaced_by: 'manage_column',
        summary: 'delete_column is now manage_column with action "delete": the same sheet_id and column.',
      },
      {
        change: 'renamed',
        tools: ['set_column_order'],
        replaced_by: 'manage_column',
        summary: 'set_column_order is now manage_column with action "reorder": the same sheet_id and order.',
      },
      {
        change: 'renamed',
        tools: ['set_description'],
        replaced_by: 'manage_column',
        summary: 'set_description is now manage_column with action "describe": the same sheet_id, column and '
          + 'description.',
        details: 'A column\'s is manage_column with action "describe" and the same sheet_id, column and description; '
          + 'a sheet\'s own (no column) is manage_sheet with action "describe", sheet_id and description.',
      },
      {
        change: 'renamed',
        tools: ['sort_sheet'],
        replaced_by: 'manage_sheet',
        summary: 'sort_sheet is now manage_sheet with action "sort": the same sheet_id, column and direction, '
          + 'without table_id.',
      },
      {
        change: 'renamed',
        tools: ['export_csv'],
        replaced_by: 'read_rows',
        summary: 'export_csv is now read_rows with format "csv": the same sheet_id, columns, where and view, and '
          + 'the same answer.',
        details: 'Call read_rows with format "csv" and the same sheet_id, columns, where and view; its answer adds '
          + 'data_version and row_generation, and other read_rows fields are refused with it.',
      },
      {
        change: 'changed',
        tools: ['manage_sheet'],
        summary: 'manage_sheet takes action "sort" (column, direction) and "describe" (description) on a sheet_id '
          + 'alone: only its other actions need table_id.',
      },
      {
        change: 'changed',
        tools: ['read_rows'],
        summary: 'read_rows takes format "csv": the rows as CSV text in csv, from columns, where and view only, cut '
          + 'at 40,000 characters as export_csv was.',
        details: 'The answer adds sheet_id, sheet_name, row_count and columns, and when cut, matching_rows, '
          + 'truncated and rest.',
      },
      {
        change: 'renamed',
        tools: ['get_run_status'],
        replaced_by: 'get_run',
        summary: 'get_run_status is now get_run with action "status": the same run_type, run_id and wait_seconds, '
          + 'and the same answer.',
      },
      {
        change: 'renamed',
        tools: ['get_run_results'],
        replaced_by: 'get_run',
        summary: 'get_run_results is now get_run with action "results": the same run_type, run_id, status_filter, '
          + 'cursor, limit and include_answers, and the same answer.',
      },
      {
        change: 'renamed',
        tools: ['list_runs'],
        replaced_by: 'get_run',
        summary: 'list_runs is now get_run with action "list": the same sheet_id, filter and limit, and the same '
          + 'answer.',
      },
      {
        change: 'renamed',
        tools: ['get_setup_run'],
        replaced_by: 'get_run',
        summary: 'get_setup_run is now get_run with action "setup": the same setup_run_id, sheet_id, setup_id, '
          + 'wait_seconds, results_from and limit, and the same answer.',
      },
      {
        change: 'renamed',
        tools: ['get_balances'],
        replaced_by: 'get_account',
        summary: 'get_balances is now get_account with action "balances", and the same answer.',
      },
      {
        change: 'renamed',
        tools: ['get_usage'],
        replaced_by: 'get_account',
        summary: 'get_usage is now get_account with action "usage": the same sheet_id, group_by, range, from, to and '
          + 'limit, and the same answer.',
      },
      {
        change: 'renamed',
        tools: ['list_saved_keys'],
        replaced_by: 'get_account',
        summary: 'list_saved_keys is now get_account with action "saved_keys": the same name and after, and the same '
          + 'answer.',
      },
      {
        change: 'renamed',
        tools: ['get_version'],
        replaced_by: 'get_account',
        summary: 'get_version is now get_account with action "version": the same since, and the same answer.',
      },
      {
        change: 'renamed',
        tools: ['list_tables'],
        replaced_by: 'get_workspace',
        summary: 'list_tables is now get_workspace with all_tables: true, and the same answer: every table with its '
          + 'sheets.',
      },
      {
        change: 'renamed',
        tools: ['get_sheet_history'],
        replaced_by: 'get_sheet',
        summary: 'get_sheet_history is now get_sheet with history: true: the same sheet_id, column, before and '
          + 'limit, and the same answer.',
      },
      {
        change: 'renamed',
        tools: ['search_enrichments'],
        replaced_by: 'find_enrichments',
        summary: 'search_enrichments is now find_enrichments with action "search": the same query, and the same '
          + 'answer.',
      },
      {
        change: 'renamed',
        tools: ['get_enrichment'],
        replaced_by: 'find_enrichments',
        summary: 'get_enrichment is now find_enrichments with action "get": the same tool_id, and the same answer.',
      },
      {
        change: 'changed',
        tools: ['get_workspace'],
        summary: 'get_workspace takes all_tables: true, which answers every table with its sheets (list_tables\' '
          + 'answer) in place of the overview.',
      },
      {
        change: 'changed',
        tools: ['get_sheet'],
        summary: 'get_sheet takes history: true with column, before and limit, which answers the sheet\'s change log '
          + '(get_sheet_history\'s answer) in place of its details.',
      },
      {
        change: 'renamed',
        tools: ['undo_run'],
        replaced_by: 'control_run',
        summary: 'undo_run is now control_run with action "undo": the same run_type and run_id, or sheet_id and '
          + 'column, and dry_run, and the same answer.',
      },
      {
        change: 'renamed',
        tools: ['control_setup_run'],
        replaced_by: 'control_run',
        summary: 'control_setup_run is now control_run with setup_run_id and action pause, resume or cancel, and the '
          + 'same answer.',
      },
      {
        change: 'renamed',
        tools: ['save_setup'],
        replaced_by: 'manage_setup',
        summary: 'save_setup is now manage_setup with action "save": the same sheet_id, name, description, columns, '
          + 'include_upstream and preview, and the same answer.',
      },
      {
        change: 'renamed',
        tools: ['delete_setup'],
        replaced_by: 'manage_setup',
        summary: 'delete_setup is now manage_setup with action "delete": the same setup_id, and the same answer.',
      },
      {
        change: 'renamed',
        tools: ['restore_setup_version'],
        replaced_by: 'manage_setup_version',
        summary: 'restore_setup_version is now manage_setup_version with action "restore": the same sheet_id, '
          + 'version_id and dry_run, and the same answer.',
      },
      {
        change: 'renamed',
        tools: ['write_formula'],
        replaced_by: 'formula_column',
        summary: 'write_formula is now formula_column with from_words (it was words) and model: the same answer, with '
          + 'changed: [], and nothing is saved.',
      },
      {
        change: 'renamed',
        tools: ['set_auto_dedupe'],
        replaced_by: 'remove_duplicates',
        summary: 'set_auto_dedupe is now remove_duplicates with keep_doing in place of columns, and the same answer.',
        details: 'Send remove_duplicates keep_doing: { column, match, phone_country, keep } to turn it on or change '
          + 'it, or keep_doing: false to turn it off (it was off: true); it answers auto_dedupe and changed as before.',
      },
      {
        change: 'renamed',
        tools: ['add_enrichment_field'],
        replaced_by: 'stored_answers',
        summary: 'add_enrichment_field is now stored_answers with action "add_column": the same sheet_id, column, '
          + 'json_path, column_name and row_id, and the same answer.',
      },
      {
        change: 'renamed',
        tools: ['add_list_rows'],
        replaced_by: 'stored_answers',
        summary: 'add_list_rows is now stored_answers with action "add_rows": the same sheet_id, column, fields and '
          + 'dedupe_path, and the same answer.',
      },
      {
        change: 'renamed',
        tools: ['create_upload_link'],
        replaced_by: 'file_link',
        summary: 'create_upload_link is now file_link with action "upload": the same sheet_id, mode, setup_id, '
          + 'max_cost_usd, allow_unpriced, models and webhook_id, and the same answer.',
      },
      {
        change: 'renamed',
        tools: ['create_download_link'],
        replaced_by: 'file_link',
        summary: 'create_download_link is now file_link with action "download": the same sheet_id, columns, where, '
          + 'view and format, and the same answer.',
        details: 'Call file_link with action "download" and the same fields; a setup call\'s items take setup_run_id, '
          + 'the call\'s id as get_run (action setup) takes it (it was setup_call_id).',
      },
      {
        change: 'changed',
        tools: ['control_run'],
        summary: 'control_run takes action "undo" (undo_run\'s), and setup_run_id with pause, resume or cancel '
          + '(control_setup_run\'s).',
        details: 'An undo needs the write scope, its dry run read; every other action still needs run.',
      },
      {
        change: 'changed',
        tools: ['formula_column'],
        summary: 'formula_column takes from_words (with model) in place of formula: one small AI call writes a '
          + 'formula, and nothing is saved (write_formula\'s).',
        details: 'from_words needs the run scope and costs money; pass the formula it answers as formula to fill the '
          + 'column.',
      },
      {
        change: 'changed',
        tools: ['remove_duplicates'],
        summary: 'remove_duplicates takes keep_doing in place of columns, keep and dry_run: one row per key is kept as '
          + 'rows arrive (set_auto_dedupe\'s).',
        details: 'keep_doing needs the write scope; rows already there stay, so call with columns once to remove '
          + 'those.',
      },
      {
        change: 'changed',
        tools: ['manage_setup_version'],
        summary: 'manage_setup_version takes action "restore" (restore_setup_version\'s), and its save, rename and '
          + 'delete now answer changed: [].',
      },
      {
        change: 'renamed',
        tools: ['call_setup'],
        replaced_by: 'apply_setup',
        summary: 'call_setup is apply_setup with items instead of sheet_id: a saved setup run on 1-100 items without a '
          + 'sheet, like a function.',
        details: 'Send apply_setup the same setup_id, items and choices with no sheet_id: estimate_only still defaults '
          + 'to true, and the answer is the same setup_call.',
      },
      {
        change: 'renamed',
        tools: ['get_setup_call'],
        replaced_by: 'get_run',
        summary: 'get_setup_call is get_run with action "setup": a call on items answers there, with its results paged '
          + 'as before.',
        details: 'Call get_run with action "setup" and the call\'s id as setup_run_id (it was setup_call_id); '
          + 'wait_seconds, results_from and limit work as before.',
      },
      {
        change: 'renamed',
        tools: ['call_enrichment'],
        replaced_by: 'run_enrichment',
        summary: 'call_enrichment is run_enrichment with items instead of sheet_id: one enrichment tool on 1-1,000 '
          + 'items without a sheet.',
        details: 'Send run_enrichment the same tool_id, items, fields, max_cost_usd, allow_unpriced and webhook_id '
          + 'with no sheet_id: estimate_only still defaults to true with items (on a sheet it stays false).',
      },
      {
        change: 'changed',
        tools: ['apply_setup', 'run_enrichment'],
        summary: 'apply_setup and run_enrichment take items instead of sheet_id, and get_run (action setup) answers a '
          + 'call on items with each item\'s outputs.',
        details: 'get_run\'s setup also takes wait_seconds, for any setup run. With items, the arguments only a sheet '
          + 'takes (inputs, names, first_rows; column_name, outputs and the rest) are refused by name.',
      },
      {
        change: 'server',
        summary: 'transfer_rows with a move takes rows holding at most 16 MB a call (a copy still 32 MB): a move '
          + 'past it is refused, naming both caps, and nothing moves.',
        details: 'A move writes each row three times in one transaction, so 32 MB of rows passed the database\'s '
          + 'room. The refusal says how much the call picked: move fewer rows, or copy a single row past the cap, '
          + 'then change_rows with action "delete".',
      },
      {
        change: 'changed',
        tools: ['manage_table'],
        summary: 'manage_table takes action star or unstar with table_id: a starred table is in the user\'s '
          + 'Favorites on the home.',
        details: 'Starring changes nothing in the table, so changed is []. The answer has the table\'s id, name and '
          + 'starred. PATCH /api/v1/tables/{id} takes starred too.',
      },
      {
        change: 'changed',
        tools: ['get_workspace'],
        summary: 'get_workspace with all_tables gives each table starred (in the user\'s Favorites) and last_opened_at '
          + '(when the user last opened it in the app, null until then).',
        details: 'Use them to find the tables the user works in. GET /api/v1/tables answers the same.',
      },
    ],
  },
  {
    version: 'v0.8.45',
    changes: [
      {
        change: 'added',
        tools: ['get_tool_guide'],
        summary: 'get_tool_guide gives a tool\'s full details. The longest tool descriptions are shorter now and end '
          + 'with "Details: get_tool_guide.": their edge cases, examples and long field notes moved there.',
        details: 'Read a tool\'s guide before its first paid or destructive call, and after a refusal. Without tool '
          + 'it lists the tools that have one. No tool or argument changed.',
      },
      {
        change: 'added',
        tools: ['call_setup', 'get_setup_call'],
        summary: 'call_setup runs a saved setup on 1-100 items without a sheet, like a function; get_setup_call '
          + 'answers each item\'s outputs once it finishes.',
        details: 'Items are objects keyed by the setup\'s inputs; estimate_only defaults to true. The call id is a '
          + 'setup run id: control_setup_run pauses or cancels it, a run webhook reports it as kind setup. Results '
          + 'are kept 24 hours.',
      },
      {
        change: 'added',
        tools: ['call_enrichment'],
        summary: 'call_enrichment runs one enrichment tool on 1-1,000 items without a sheet, refused up front instead '
          + 'of pausing halfway when it could pass max_cost_usd, the daily limit, the treg balance or the token cap.',
        details: 'It answers a run_id: get_run_status and get_run_results answer for it, with row_index as the '
          + 'item. estimate_only defaults to true.',
      },
      {
        change: 'changed',
        tools: ['create_upload_link', 'create_download_link'],
        summary: 'create_upload_link takes setup_id (with max_cost_usd) instead of sheet_id: the file\'s rows become a '
          + 'setup call\'s items, and the call starts once the file is in.',
        details: 'get_setup_call pages results with results_from and limit (next_from says where the next page '
          + 'starts); create_download_link takes setup_call_id to save every item\'s inputs and outputs as a CSV.',
      },
      {
        change: 'changed',
        tools: ['manage_sheet', 'get_sheet'],
        summary: 'manage_sheet tries column changes on sample rows: test copies a sheet\'s top rows and setup into a '
          + 'hidden copy, apply_test makes the copy\'s setup the sheet\'s and puts the sample results back, '
          + 'discard_test drops it.',
        details: 'Work in test.test_sheet_id with the usual tools; meanwhile the sheet answers busy to every change '
          + 'and its webhook deliveries wait (get_sheet\'s test). apply_test is a dry run unless dry_run is false.',
      },
      {
        change: 'changed',
        tools: ['get_usage'],
        summary: 'get_usage counts runs on a sheet\'s test copy under that sheet, also after the test ends: their '
          + 'rows have on_test_copy: true, apart from the sheet\'s own column of the same name.',
        details: 'The whole account\'s usage lists them under the tested sheet too, not as a deleted sheet. REST: GET '
          + '/usage, whose CSV has an On sample rows column.',
      },
      {
        change: 'changed',
        tools: ['get_usage'],
        summary: 'get_usage lists what a call without a sheet ran as call: true, with sheet_id and sheet_name null, '
          + 'not as a deleted sheet; by column every call adds up in one row.',
      },
      {
        change: 'changed',
        tools: ['manage_sheet_webhook'],
        summary: 'manage_sheet_webhook takes set_auto_delete and auto_delete_off: a webhook sheet keeps its newest '
          + 'keep_rows rows and deletes older ones once they are finished, not to the trash.',
        details: 'A row leaves once every auto-run column has run on it and, with success_column, once that has a '
          + 'result; copy_to_sheet_id copies it to another sheet first. get\'s webhook has auto_delete, null while '
          + 'off.',
      },
      {
        change: 'changed',
        tools: ['manage_sheet_webhook'],
        summary: 'manage_sheet_webhook\'s set_auto_delete takes mode "rules" with where (read_rows\' language): older '
          + 'webhook rows are deleted once they pass it, whether auto-run has run on them or not.',
        details: 'get\'s auto_delete has mode and where. A switch to rules needs success_column: null when one is '
          + 'set; a switch back to actions_finish clears the rules.',
      },
    ],
  },
  {
    version: 'v0.8.44',
    changes: [
      {
        change: 'changed',
        tools: ['run_enrichment', 'waterfall_column'],
        summary: 'run_enrichment and waterfall_column take rate_limit_retries (0-10, default 5): how many times a '
          + 'step retries for free when providers answer 429.',
        details: 'Each waterfall step and check counts its own, and a verified email\'s finds and checks share one. '
          + 'Reruns, auto-run and waterfall_column describe keep it. Set 0 to fail fast on a 429, or up to 10 to '
          + 'wait longer for tight provider limits.',
      },
      {
        change: 'changed',
        tools: ['list_tables'],
        summary: 'list_tables no longer counts every row on the call: a sheet whose rows changed is counted first, '
          + 'waiting up to 2 seconds. One still being counted then answers its last count with '
          + 'row_count_updating: true.',
        details: 'row_count_updating means that row_count may be out of date: call list_tables again in a moment for '
          + 'the new count. GET /api/v1/tables answers the same.',
      },
      {
        change: 'changed',
        tools: ['create_download_link'],
        summary: 'create_download_link takes format: csv (default) or jsonl, one {"id", "data"} object a line as '
          + 'read_rows answers a row, values keeping their type.',
        details: 'Use jsonl to feed a script or another tool; CSV stays the one to open in a spreadsheet. REST: GET '
          + '/sheets/:id/export?format=jsonl.',
      },
      {
        change: 'changed',
        tools: ['run_ai_column', 'run_http_enrichment', 'run_enrichment', 'waterfall_column'],
        summary: 'save_only: true stores a column\'s new setup and runs nothing (no rows, no cost). It answers '
          + 'saved: true and run_id, the setup\'s record: control_run rerun with it runs the column so.',
        details: 'A new column is made empty. An existing HTTP API column takes a new setup only this way. Refused '
          + 'with estimate_only, output_columns, a list job, or what only a run takes (target_row_ids, preview_rows).',
      },
      {
        change: 'added',
        tools: ['social_research'],
        summary: 'social_research makes a table of social posts on a topic (TikTok, Instagram, YouTube, X), with '
          + 'transcripts, an AI breakdown, creators, their usual views and comments set up and not run; find_posts '
          + 'searches (paid).',
        details: 'create is free. find_posts is an estimate unless estimate_only is false, then needs the estimate\'s '
          + 'high_usd as max_cost_usd; running it again adds only new posts. Run the steps on the Top posts view\'s '
          + 'rows with each column\'s own run.',
      },
      {
        change: 'changed',
        tools: ['export_csv'],
        summary: 'export_csv puts its leading quote on a cell whose first visible character is a formula trigger: '
          + 'after spaces or invisible characters, and for full-width forms like ＝, not only at the start.',
        details: 'Spreadsheet apps hide the quote and show the text; import_csv takes it off again. A plain number '
          + 'after spaces, like " -5", is left as it is.',
      },
      {
        change: 'changed',
        tools: ['read_rows', 'control_run'],
        summary: 'Out of date now checks each row against the columns its own run read: a new setup that reads other '
          + 'columns no longer marks the rows made before it out of date.',
        details: 'read_rows where out_of_date, include_status and control_run\'s out_of_date modes agree. A row made '
          + '16 or more such setups ago never reads out of date.',
      },
      {
        change: 'added',
        tools: ['list_prompt_starters'],
        summary: 'list_prompt_starters gives good first prompts for an AI column on a sheet, the ones the app offers, '
          + 'each as run_ai_column\'s arguments.',
        details: 'Qualify, classify, an opener, a lead score and a company profile, written with the sheet\'s own '
          + 'columns. Fill in the [square brackets] before running one. REST: GET /sheets/:id/prompt-starters.',
      },
      {
        change: 'changed',
        tools: ['transfer_rows'],
        summary: 'A transfer_rows retry with its idempotency_key answers its first transfer even while either sheet '
          + 'is busy, and doesn\'t count toward the 10 transfers a minute.',
        details: 'A new key, or the same key with other arguments, is still refused as busy while a sheet is.',
      },
      {
        change: 'server',
        summary: 'read_rows with include_status gives a condition_not_met cell a why: each part of the column\'s "Only '
          + 'run if" the row fails now, with what the cell holds. Free, no AI.',
        details: 'check_run_condition\'s sample rows that fail carry the same why. A row that passes the rule now '
          + '(its cells changed since) says so: rerun it to fill it.',
      },
      {
        change: 'changed',
        tools: ['hiring_signals'],
        summary: 'hiring_signals takes action "update" (write scope, free): change min_roles, leave_out_companies or '
          + 'both after create. They apply from the next check.',
        details: 'A company kept off before gets its row at the next check if it passes now; a row already on '
          + 'Companies stays. null resets one (every company, none left out). PATCH /api/v1/hiring/{id} does the same.',
      },
      {
        change: 'added',
        tools: ['manage_sheet_webhook'],
        summary: 'manage_sheet_webhook sets up a sheet\'s incoming webhook, where each JSON event POSTed becomes a '
          + 'row: get, create, turn_on, turn_off, rotate, add_field, remove_field, new_token, remove_token and '
          + 'delete.',
        details: 'get needs read, the rest write. The url shows only to a write key, until the first event; then '
          + 'rotate makes a new one. new_token answers a token, shown once, that senders must send as '
          + 'Authorization: Bearer <token>.',
      },
      {
        change: 'changed',
        tools: ['set_auto_run'],
        summary: 'set_auto_run takes waiting_rows on a resume (paused false): run (default, as before), empty_only '
          + 'or skip, for the rows added or changed while auto-run was paused.',
        details: 'empty_only drops the waiting rows whose cell already holds a value ("keep existing results"); skip '
          + 'drops every waiting row, so only rows added or changed from now on run. PUT '
          + '/api/v1/sheets/{id}/enrichment-auto-run takes the same.',
      },
      {
        change: 'changed',
        tools: ['manage_table', 'manage_sheet'],
        summary: 'manage_table and manage_sheet create take webhook: true to give the new sheet an incoming webhook '
          + 'in the same call. The answer\'s webhook has its url.',
      },
      {
        change: 'changed',
        tools: ['set_auto_run'],
        summary: 'set_auto_run takes start_delay_s (0-600, default 0): a row waits that many seconds after its last '
          + 'change before auto-run runs it. Its answer lists each column\'s start_delay_s.',
        details: 'For rows filled in over a while (by hand, a webhook in parts, another column): each new write starts '
          + 'the wait again. Omitted keeps it; null sets 0. PUT /api/v1/sheets/{id}/enrichment-auto-run takes it too.',
      },
      {
        change: 'added',
        tools: ['manage_run_schedule'],
        summary: 'manage_run_schedule reruns a sheet\'s or a table\'s run columns on a schedule: daily, on weekdays, '
          + 'weekly, monthly or every N hours, at a time in a time zone.',
        details: 'Each firing is a column run as the token that made it (get_setup_run follows it). max_cost_usd '
          + 'refuses a firing that could cost more; last_error says why a firing didn\'t start.',
      },
      {
        change: 'added',
        tools: ['run_columns'],
        summary: 'run_columns runs several of a sheet\'s run columns again in one call, on the rows a mode picks '
          + '(among row_ids or a where), with an estimate first and an optional max_cost_usd.',
        details: 'A column reading another chosen column waits for that one\'s whole run. It answers a setup_run: '
          + 'follow it with get_setup_run, and pause, resume or stop it with control_setup_run.',
      },
      {
        change: 'changed',
        tools: ['get_setup_run', 'control_setup_run'],
        summary: 'A column run (run_columns) shows as a setup run with no setup: setup_id null, column_run with its '
          + 'mode and rows, and a step for each column (kind can be waterfall).',
      },
    ],
  },
  {
    version: 'v0.8.43',
    changes: [
      {
        change: 'changed',
        tools: ['hiring_signals'],
        summary: 'hiring_signals create takes min_roles (companies with fewer matching roles get no Companies row) '
          + 'and leave_out_companies (websites that get none). Their roles are still searched and paid for.',
        details: 'create and get answer them, and each check\'s companies_kept_off, only for a table made with '
          + 'them. Refused: a company in both companies and leave_out_companies (careers.ramp.com is ramp.com), or '
          + 'a left-out website no company can have.',
      },
      {
        change: 'changed',
        tools: ['waterfall_column', 'run_enrichment', 'apply_setup', 'control_run'],
        summary: 'A provider name in provider_order or skip_providers that treg\'s catalog doesn\'t list for the '
          + 'tool is refused, with the names it knows. It used to be dropped without a word, so a misspelled skip '
          + 'kept nothing out.',
        details: 'A name saved on a column before treg dropped that provider is ignored, not refused, and named in '
          + 'the answer\'s notes. A list for a tool whose providers the catalog doesn\'t list right now is '
          + 'refused: try again, or leave the list out.',
      },
    ],
  },
  {
    version: 'v0.8.38',
    changes: [
      {
        change: 'changed',
        tools: ['hiring_signals'],
        summary: 'hiring_signals create takes description_words (only roles whose description mentions one), '
          + 'leave_out_description_words, leave_out_title_words, seniority, employment_types and companies.',
        details: 'A table made with any of them has a Searches column for each and searches the one job index that '
          + 'takes them; create answers them. check\'s free count takes them all.',
      },
    ],
  },
  {
    version: 'v0.8.32',
    changes: [
      {
        change: 'added',
        tools: ['hiring_signals'],
        summary: 'New tool hiring_signals: a table of the companies hiring for chosen roles, and what is new at each '
          + 'check. create is free; check is paid and estimates first.',
        details: 'check with estimate_only:false and max_cost_usd (the estimate\'s high_usd) starts one enrichment '
          + 'run (follow it with get_run_status) adding only roles never found before, then sums up Companies: '
          + 'read_rows with New roles > 0.',
      },
    ],
  },
  {
    version: 'v0.8.17',
    changes: [
      {
        change: 'changed',
        tools: ['get_run_status'],
        summary: 'get_run_status with wait_seconds answers when the run\'s status changes (it ends, pauses or fails) '
          + 'or the time is up, no longer at each batch of rows.',
        details: 'For progress on the way, pass a short wait_seconds: every answer has processed_rows. With 10 waits '
          + 'of your account already open, it answers at once with waited: false and retry_after_seconds.',
      },
      {
        change: 'changed',
        tools: ['transfer_rows'],
        summary: 'transfer_rows refusing a column the destination lacks (column_mode require_existing) names the '
          + 'destination\'s close columns, and the ways on: columns, column_mapping or column_mode create_missing.',
        details: 'Into a brand-new sheet (only its starter column and blank rows), it names only column_mode '
          + 'create_missing: the other ways are refused there the same way.',
      },
    ],
  },
  {
    version: 'v0.8.16',
    changes: [
      {
        change: 'added',
        tools: ['get_workspace'],
        summary: 'get_workspace says where you are in one call: your token\'s scopes and spend, the enrichment daily '
          + 'limit, the tables and sheets changed most recently, and the runs going now. Call it first.',
        details: 'It lists at most 20 tables, 50 sheets, and 20 runs and setup runs, with the totals, and counts rows '
          + 'up to 10,000 (row_count_at_least: true means more). note names the tool that lists what it left out.',
      },
      {
        change: 'server',
        summary: 'A tool error for an unknown sheet, table, column, run or setup adds the close matches among yours '
          + '(names and ids), or says it is in the trash, and names the tool that lists them.',
        details: 'Call again with an id it names. An error listing many unknown columns gets close matches for the '
          + 'first 5. apply_setup\'s names get the setup\'s own columns. The tool\'s own words still come first, so a '
          + 'check on them still works.',
      },
      {
        change: 'server',
        summary: 'Arguments that do not fit a tool\'s input schema are refused in plain words: the field, what it '
          + 'takes (its type, range or choices) and what was sent.',
        details: 'It is still a tool result with isError that starts "Input validation error: Invalid arguments for '
          + 'tool <name>:". A message a field sets itself (such as max_chars_per_cell\'s range) is unchanged.',
      },
      {
        change: 'server',
        summary: 'A refusal for a missing scope also says how to get it: the user makes a token with that scope '
          + 'ticked in Cubex (Settings, then Agent access).',
      },
      {
        change: 'server',
        summary: 'A tools/call whose arguments are not an object still gets -32602, now naming what was wrong in '
          + 'plain words instead of the raw list of issues.',
        details: 'A request whose MCP-Protocol-Version header names a version Cubex does not speak gets 400 with '
          + '-32022 and every version it speaks in data.supported, as the 2026-07-28 transport asks.',
      },
      {
        change: 'server',
        summary: 'The server instructions are half as long and start with get_workspace; each tool\'s description '
          + 'says the rest.',
      },
      {
        change: 'server',
        summary: 'Every tool that writes answers changed: for each sheet it wrote, the columns and rows it touched, '
          + 'row_ids (the first 100) and the sheet\'s data_version and row_generation after it.',
        details: '[] for a preview, dry run, estimate, or a sheet or table renamed, moved or deleted; a replay '
          + 'answers the first call\'s. more_coming: true means a run or fill goes on, so read again later. Tools '
          + 'that write no sheet data leave it out.',
      },
    ],
  },
  {
    version: 'v0.8.14',
    changes: [
      {
        change: 'changed',
        tools: ['get_version'],
        summary: 'get_version takes since, a release like "v0.8.13", and then adds changes_since: what changed for '
          + 'agents in every release after it, oldest first.',
        details: 'Call it with the version you last used when you start on a server you have used before, or when a '
          + 'tool you expect is missing.',
      },
      {
        change: 'server',
        summary: 'The server instructions start with the running Cubex version and what changed for agents in it.',
      },
      {
        change: 'server',
        summary: 'A call to a tool a release removed or renamed gets a tool error naming what replaced it, instead of '
          + '"Tool not found".',
        details: 'Call the tool it names, and list the tools again: your list is older than the server.',
      },
      {
        change: 'server',
        summary: 'Every tool declares an outputSchema in tools/list: the fields its structuredContent holds.',
        details: 'The schemas are open: a later release may add fields, so ignore the ones you do not know. A '
          + 'field marked optional is there only in some cases (an estimate, a preview, a dry run).',
      },
      {
        change: 'server',
        summary: 'The where language is described once, on read_rows\' where, and the "Only run if" rule language '
          + 'once, on check_run_condition; the other tools\' where and run_if point there.',
        details: 'Their shape is unchanged: the same where and run_if work on every tool that takes them.',
      },
    ],
  },
  {
    version: 'v0.8.13',
    changes: [
      {
        change: 'added',
        tools: ['get_version'],
        summary: 'New tool get_version: the running Cubex version, the latest release and whether it is newer.',
        details: 'It takes no arguments and costs nothing. update_available is null when it cannot be told: a build '
          + 'that is not a release, or no answer from the daily release check yet.',
      },
      {
        change: 'server',
        summary: 'serverInfo.version is the running Cubex version (like "v0.8.13"), not "1.0.0".',
        details: 'A build that is not a release reports its build line, and one that does not record its version '
          + 'reports "unknown".',
      },
    ],
  },
];
