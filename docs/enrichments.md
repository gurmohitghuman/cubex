# Enrichments

Enrichments look things up for each row of a sheet: a verified work email, a phone number, a person's title and company, a company's size and industry, or a list such as the people who work at a company. Cubex runs them through [treg.to](https://treg.to), a service that connects to 100+ data providers, using your own treg key. treg bills your treg balance; Cubex itself charges nothing.

You pick a job, match its inputs to your columns, try it on 5 rows, then run the rest. The answers land in new columns, and you can turn on auto-run so new rows fill themselves.

## What enrichments do

In the sheet header, click the arrow next to **AI Column**, then **Enrichment**. The drawer opens on the popular jobs:

| Job | What it does |
|---|---|
| Verified work email | Finds an email, checks it, and tries other providers until one passes. |
| Find phone number | Finds a phone number from a name and company, or a LinkedIn URL. |
| Verify email | Checks whether a mailbox accepts mail before you send. |
| Person from LinkedIn or email | Fills in name, title and company for a person. |
| Company from domain | Fills in size, industry and location for a company. |
| People at a company | Adds the people it finds as rows in another sheet. |
| Find companies | Adds the companies it finds as rows in another sheet. |
| Google search results | Adds the top Google results for each row's search as rows in another sheet. |

For anything else, type what you want to find in the search box ("work email", "phone", "tech stack") to search treg's catalog. Results come in two groups:

- **Waterfalls** ask several providers in turn, and stop at the first one that finds the answer. You choose which providers take part and in what order.
- **Single providers** ask one provider.

Prices come live from treg and show on every job and provider. Most providers charge only when they find something ("$0.0050 when found"). Some charge for every try, found or not, and the setup says so. In a waterfall you pay for the providers that charged on the way to the answer, so with "when found" providers that's only the one that found it.

## What you need

- **A treg account with money on its balance.** treg is prepaid. Sign up at [treg.to](https://treg.to/app) and top up under [Billing](https://treg.to/app#billing).
- **A treg team API key.** A personal login token (the one `treg login` makes) doesn't work, and Cubex tells you so when you save it.
- **Cubex able to reach treg.to** over the internet.
- **A sheet with the inputs**, for example people's names and their company websites, emails, LinkedIn URLs or company domains.

You can also connect your own keys with data providers at treg. Calls on those keys are billed by the provider directly, not from your treg balance, and Cubex's limits can't cover them.

## Set up your treg key

1. In treg, open your team, then **API keys**, then **Create key**. Copy the key.
2. In Cubex, open **Settings → Enrichment**, paste it into **treg API key**, and click **Save Key**. Cubex tests it right away and shows what treg says.
3. Below the key, check the **Daily limit**: $10 a day by default, for all enrichments together.

The key is stored encrypted and only ever sent to treg. It isn't shown again; to change it, paste a new one, or click **Clear Key**.

## Your first enrichment

Say you have a sheet of leads with **Name** and **Website** columns and you want a work email for each.

1. Open the sheet, click the arrow next to **AI Column** and choose **Enrichment**.
2. Under **Popular**, pick **Verified work email**.
3. **Inputs.** Cubex matches inputs to columns by name. Check that the person's name points at **Name** and the company domain at **Website**. **Clean up to a domain** turns `https://www.acme.com/about` into `acme.com`. Each extra input you map lets more providers try.
4. **Providers.** The waterfall's providers, in the order they're asked. Drag them (or use the arrows) to change the order, and switch off any you don't want; a provider you switch off is kept out of the email checks too. Only the providers switched on are asked. The column keeps that list, so reruns and auto-run ask the same ones, and a provider treg adds later shows switched off here until you switch it on. Providers on your own keys and free sources always go first. **Only the first provider that can answer runs** is cheaper but finds less.
5. **Email checks.** Choose which addresses count: **Valid only (safest)**, **Valid or catch-all**, or **Valid, catch-all or risky**. **Try a guess first** checks a common pattern (such as `first.last@domain`) before paying for a find; the guess costs only the check, which is free with some checkers. If a found address doesn't pass, it tries up to 3 finds per row, skipping providers already tried.
6. **Outputs.** The new columns: **Work email**, **Email status** and **Found by** (and **Checked by**, off by default). Rename them if you like.
7. **Rows and limits.** Which rows to run on (all rows, the rows in the current filter, or the rows you selected), **Only run if** (see [Only run if](#only-run-if)), **Max per row**, **Stop the run at**, **Always call again** and **Auto-run**. See [Costs and limits](#costs-and-limits) and [Auto-run](#auto-run).
8. Read the gray box: the estimated cost for the rows, your treg balance, and what's left of today's limit. Rows missing an input are skipped and cost nothing.
9. Click **Run on 5 rows**. It runs the first 5 rows that match, and the drawer shows each row's result and what it cost.
10. If the results look right, click **Run on N more rows** and confirm. The confirm repeats the estimate and the limit the run stops at.

The run fills a status column (named after the job) and the output columns. You can close the drawer; the cells keep filling. To come back to the run while it's running or paused, use **View Run** in the status column's menu.

What the status column says:

| Cell | Meaning |
|---|---|
| `✅ Found` | A provider found it. The output columns are filled. |
| `✅ Valid`, `✅ Catch-all`, `✅ Risky` | Verified work email found an address that passed your email checks, and how the checker rated it. |
| `⏭️ Not found` | No provider found anything. For a single tool whose treg catalog entry says its 404 means "no such record" (such as Crawl4AI's company lookup), a 404 from the provider reads this too, and costs nothing. Any other 404 reads `❌`. |
| `⏭️ Budget ran out` | Max per row stopped the waterfall before a provider found it. |
| `⏭️ No valid email found`, `⏭️ Only a catch-all address (not accepted)` | Verified work email found nothing your email checks accept. Email status (and Checked by, if you added it) is still filled; Work email isn't. |
| `❌ …` | The row failed, with the reason. |
| `⏳ Processing...` | The row is running. |
| `⏭️ Condition not met` | **Only run if** kept the row out. It wasn't enriched and cost nothing. |

An empty status cell means the row hasn't run. To see only the rows that failed, pick **Rows with errors** in the column's menu (its **Run state** item has rows not run yet, still running and the rest). Click the status column's header for its menu: **Run N empty or out-of-date rows**, **Retry N failed rows**, **Run Selected Rows** (when you've selected rows), **Force run all N rows**, **Edit Enrichment** and the auto-run settings. **Edit Enrichment** opens the column's setup: **Save** keeps your changes without running anything (the next run uses them), and **Save and run** runs it on the rows you pick. A row is out of date when one of its input cells changed since the row was enriched; empty rows include those that show `⏭️ Condition not met`, and the rule is checked on them again. Each run shows its estimate in a confirm first. Running rows again replaces their results, and they cost again. A status column with failed rows says **N failed, retry** in its header: one click runs them again, with a run limit sized to them. To run one row, hover its cell and click ▶.

## Examples

### Verified emails for a lead list

Follow [Your first enrichment](#your-first-enrichment). Two useful changes:

- If some rows already have an email, add **Only run if**: `{{Email}} is empty`, so you only pay for the rows that need one.
- If you need more addresses and can live with some bounce risk, set **Email checks** to **Valid or catch-all**. Catch-all domains accept every address, so the checker can't confirm the mailbox.

### Company data from domains

You have a list of companies with a **Domain** column.

1. Click **Enrichment** and pick **Company from domain**.
2. Map the company domain input to **Domain**.
3. Under **Outputs**, pick the fields you want as columns (size, industry, location and whatever else the job returns).
4. **Run on 5 rows**, check the results, then run the rest.

Later, if you want a field you didn't pick, click a cell and use **Add as column** in the answer panel. It fills from the answers you already have, for free. See [The answer panel and adding fields](#the-answer-panel-and-adding-fields).

### People at companies into a new sheet

You have a sheet of target accounts and want the people who work there, one row per person, in a sheet of their own.

1. Click **Enrichment** and pick **People at a company**.
2. Map the inputs (for example the company domain to **Website**).
3. **Put each result in**: **A new sheet**, and name it, for example `People`. It's added as a new tab of this table when the run starts. Or pick **Another sheet** of this table; new rows go after the rows it has.
4. **Provider**: a job that adds rows asks one provider, because each provider returns its own fields. Pick one.
5. **Results per row**: how many people to keep per company (10 by default, up to 100). This is the price dial: a provider that charges per result bills each one.
6. **Also copy from this row**: for example **Company**, so each new row says which account it came from.
7. Click **Run on 5 rows**. When they finish, the drawer shows the fields the results really have. Pick the ones to keep under **Fields to keep**. To avoid duplicates on later runs, turn on **Skip results already added, matched on** and choose a field such as the LinkedIn URL. Click **Add these rows**.
8. Click **Run on N more rows** to do the rest with the same fields.

The status column says what each account added (`✅ 10 rows added`, with `, 2 already there` when duplicates were skipped). If the destination sheet reaches its row limit, the run pauses; make room, then resume.

### Companies hiring for a role

**Find companies hiring** (in **New table**, or below Popular in the enrichment drawer) makes a ready-made table: a Searches sheet with a row per role title, and an enrichment column on it that adds the roles each search finds to a Roles sheet. That column keeps the rows from before: running it again adds only roles the sheet never had (a role you deleted from it isn't added again), and nothing goes to the trash. Each check then sums the roles up per company on the Companies sheet, with what's new since the check before. A table made with "Companies with at least N matching roles" or companies to leave out gives a row only to the companies they keep; the other companies' roles are still searched and paid for, and stay in Roles. See [Find companies hiring](guide.md#find-companies-hiring).

### From a webhook to Smartlead, hands off

New sign-ups arrive by webhook. You want each one to get a verified work email and, if the email is valid, go straight into a Smartlead campaign. Three columns do it, each filling the next.

1. **The webhook.** Set up a [webhook](webhooks.md) on a sheet, send a test event with a person's name, company and website, and pick those fields as columns (say **Name**, **Company** and **Website**). Then send a second test event, so the sheet has a row with those fields filled. Use your own name and company, so the lead that reaches Smartlead in step 4 is you.
2. **Find the email.** Click **Enrichment**, pick **Verified work email**, map **Name** and **Website**, and set **Email checks** to **Valid only (safest)**. Under **Rows and limits**, check **Auto-run** and set its cap (for example $5 a day). Run it on the test row. Auto-run turns on with that run.
3. **Save your Smartlead key.** In **Settings → Enrichment**, under saved API keys, save your Smartlead API key as `smartlead_key`.
4. **Push to Smartlead.** Click the arrow next to **AI Column**, then **HTTP API**, and set up the request that adds a lead to your campaign:
   - Method `POST`, URL `https://server.smartlead.ai/api/v1/campaigns/<campaign id>/leads?api_key={{smartlead_key}}`
   - Body:

     ```json
     {"lead_list": [{"email": "{{Work email}}", "company_name": "{{Company}}", "website": "{{Website}}"}]}
     ```

   Add other fields (first name, custom fields) the same way; Smartlead's API documentation lists them. Name the column `Add to Smartlead`, try it, and run it while the test row is the only row with an email. Both send a real request, so use a test campaign.
5. **Turn on its auto-run.** Open the **Add to Smartlead** column's menu and click **Turn On Auto-run**. Add **Only run if**: `{{Email status}} is "valid"`, and set **At most** to the leads you want a day (500 by default). Click **Turn on**.

From now on, each event adds a row, Verified work email fills it within its daily cap, and Add to Smartlead sends the lead. An HTTP API auto-run waits until every column its request uses is filled, and with **Valid only** the Work email column is only filled for addresses that passed, so rows without a valid email never go out.

Email status is always one of `valid`, `catch-all`, `risky`, `invalid` or `not checked`, so this condition is safe to rely on. The checker's own word (for example "deliverable") shows in the answer panel.

When you run a column that other auto-runs read, the run's confirm lists them before you start, for example "Also runs: Add to Smartlead (sends up to 1,204 requests)." An enrichment in that list shows its estimated cost.

Anyone who has this sheet's webhook URL can now add rows that spend your treg balance and send leads to Smartlead, up to the caps you set. Treat the URL like a password.

## Tools that answer later

Some treg tools start a job instead of answering at once. **Start a Google Maps lead scrape with emails** is one: every Google Maps business of a category in a country, states or cities, with emails, phones, websites, addresses and ratings. Cubex runs these like any job that adds rows, one job per row:

1. **Each row starts a job.** treg holds the most the job can cost when it starts (for a Maps scrape, `total_limit` leads at $0.0019 each) and the row shows `⏳ Processing...`. While its jobs run, the run steps aside so other runs can go, and the drawer says "1 row waiting for the provider's results".
2. **Cubex checks each job now and then**, as often as the tool asks (every minute for a Maps scrape). The checks are free.
3. **When a job ends**, Cubex reads what treg finally charged (for a Maps scrape, the leads with an email it delivered) from treg's record of the call, and the run's cost and the daily limit count that from then on instead of the hold. A failed job costs nothing. If treg hasn't settled the charge yet, Cubex asks again in the background, less often each time, and corrects the run's cost, the daily limit and the access token's spend once it has. These asks are free too.
4. **The results become rows** in the sheet you picked. Run on a few rows first, pick the fields to keep, then run the rest, as in [People at companies into a new sheet](#people-at-companies-into-a-new-sheet). One job's file can add up to 100,000 rows; they are added a few thousand at a time. A tool whose results come in its answer instead (such as an AI search answer) fills the row's columns, like any tool.

Good to know:

- **Stopping never stops a job.** Pausing or cancelling a run leaves its jobs running at the provider, since they are paid for. A later run of the same row with the same inputs (a resume, a rerun, auto-run) picks the job up again instead of starting a new one, however long ago it started. Past its time limit (a day for a Maps scrape) it asks about the job first: one that finished adds its results, while one still running, or one treg can't find, has been given up, so it ends and a new job starts (charged again). A rerun after the results came starts and pays for a new job.
- **The hold counts at once.** Until a job ends, the daily limit and the run limit count its whole hold. When a limit is reached, no new job starts, and the jobs already started are still followed to the end.
- **`total_limit` is a fixed number for the run**, not a column: it sets each job's hold, so Cubex needs it before the run starts. "Results per row" doesn't apply to these tools; this input decides how many results a job returns.
- **The results file comes from the provider's file host**, not treg: a link treg gives, valid for 15 minutes (for Maps scrapes, Cloudflare R2 storage). Cubex downloads it with the same checks as HTTP API columns (no private or local addresses, no redirects) and without your treg key, up to 200 MB in 10 minutes.
- **A job that runs past its time limit** (a day for a Maps scrape) fails its row, and treg releases its hold.
- **When Cubex can't get an answer about a job** five times in a row, the row fails and says so. Rerun it to ask again: the job is kept, at no new charge. When the answers say the job can't be found anymore (treg or the provider forgot it), the row says that instead: a rerun starts a new job, which is charged again. Past its time limit, the job ends instead.
- **If treg can't say what a job finally cost**, Cubex keeps counting the hold: it may count too much, never too little.
- **A charge settled by usage is held at its most.** Some tools charge by the usage the provider reports, such as the add-ons a ChatGPT search used. treg holds the most one call can cost when it starts (the price's fallback or its worst case, from treg's catalog) and gives the rest back once the provider reports it, so the estimate's high and the max per row count that most. Some tools that answer at once are priced this way too.
- **Only results Cubex can read are offered.** A tool that answers later is listed when its results come in its answer or as a CSV file. One whose results come as a zip, a spreadsheet file or a page link isn't offered.
- Tools that answer later can't be a step of a waterfall column.

## Only run if

**Only run if** runs the enrichment only on rows that pass a rule. You'll find it under **Rows and limits**, in the **AI Column** and **HTTP API** drawers, and in the auto-run settings.

1. Click **Add a rule**.
2. Say which rows should run, for example "SaaS or fintech companies with more than 50 people", and click **Write the rule**. Your default AI model writes it with one small call; the box says which model it uses. The model sees your column names and a few values from the first rows, so the rule uses the words your sheet really holds.
3. Check the rule under **Rule**, and edit it if it isn't right. Cubex checks it on the whole sheet as you type and shows how many rows will run, with the first rows and whether each one runs.

You can also skip step 2 and write the rule yourself:

| Check | Example |
|---|---|
| is, is not | `{{Industry}} is "SaaS"` |
| contains, does not contain | `{{Title}} contains "head"` |
| is empty, is not empty | `{{Email}} is empty` |
| >, <, >=, <= | `{{Employees}} > 50` |

Join checks with `AND`, `OR` and `NOT`, and use brackets when you mix them: `({{Industry}} is "SaaS" OR {{Industry}} is "Fintech") AND {{Employees}} > 50`.

- Columns go inside `{{ }}`, named as in the sheet. Text checks ignore upper and lower case.
- `>` and `<` need a plain number in the cell. A cell like `51-200` isn't a number, so use `is` or `contains` on such columns.
- Cells that hold Cubex's own words (`⏳`, `❌`, `⏭️`, `➕`) count as empty. A rule on a column that another rule left out keeps those rows out too, so you can chain columns: an AI column answers "Good fit: yes or no", and the enrichment runs only where `{{Good fit (Output)}} is "yes"`.
- Rows the rule leaves out show `⏭️ Condition not met` and cost nothing. A cell that already holds a result from an earlier run keeps it.
- A request that needs a judgment no column holds ("is a good fit") can't become a rule. Run an AI column that answers the question first, then write the rule on that column.
- Reruns of the column use its rule too. Renaming a column updates the rules that name it.
- In auto-run, a row that doesn't pass waits (with no marker) and is checked again when a column the rule reads changes.

## Costs and limits

Every call is priced by treg and paid from your treg balance. Cubex shows the estimate before each run and gives you three limits.

- **Max per row.** The most one row may cost. Cubex sends it to treg with each call, and a waterfall skips any provider that would take the row past it (the row then says `⏭️ Budget ran out`). Leave it empty to use the default, which lets every provider you kept answer.
- **Stop the run at.** The most the whole run may spend. The run pauses when it gets there; you can raise it and resume. Empty uses the high end of the estimate.
- **Daily limit.** The most all enrichments may spend in a day, counting runs you start, auto-runs and agents together. It's $10 by default and resets at midnight UTC. Change it (or turn it off) in **Settings → Enrichment**. Only you can change it, in the app; an agent's access token can't.

The estimate is a range. The low end is every row found by the cheapest provider; the high end is every row spending its whole Max per row. Most rows cost less than the high end.

Other things that affect cost:

- Rows missing an input are skipped and cost nothing.
- Rows in the same run with the same lookup reuse one answer: the others make no call and cost nothing.
- **Found answers are reused.** A row whose lookup (the same tool, the same inputs and the same provider choices) found something in any run of any sheet in the last 30 days fills from that answer: no call, no cost, and nothing counts toward your limits. The estimate says how many rows will (`312 rows reuse answers found in the last 30 days, at no cost`) and prices the others, and the cell's answer panel says when and in which sheet the answer was found. Rows that found nothing or failed always call again. Change the days, or turn it off with 0, in **Settings → Enrichment → Reuse found answers**. Answers from before this version aren't reused.
- **Always call again** calls treg for every row: no answer from an earlier run is reused, and treg is asked not to answer from its own store of earlier lookups. Without it, treg can also answer a repeat lookup from that store, which can be cheaper.
- Providers on your team's own keys at treg bill your team directly. Cubex can't estimate those calls, and no Cubex limit covers them. If treg does charge for one (for example, it starts pricing the tool), that charge counts toward your daily limit, and the run pauses once the day's charges reach it.

To see what you spent: the run screen shows each row's cost, the status column's header shows what the column spent when you hover it, and **Settings → Enrichment → Spending on enrichments** shows the last 7, 30 or 90 days by column. A sheet's **Usage** (in the **⋯** menu of its toolbar) shows what its runs ran and cost (AI, HTTP API and enrichment columns, deleted ones too) by column, day or run, for this week, this month, last week, last month or days you pick, and downloads it as CSV. Runs made while you test changes on sample rows count there too, marked **on sample rows**, and so does their enrichment spend in Settings.

## Auto-run

Auto-run keeps an enrichment (or an HTTP API column) filling rows by itself. It runs on new rows, and on rows whose inputs get filled, at most once a row. It repeats the column's newest run, with the same setup.

- Rows already in the sheet when you turn it on are left alone. Use the column menu's run actions for those.
- A row it already ran isn't run again when you edit it. A row that failed gets another try when one of its inputs is written.
- **Only run if** applies to auto-run too: a row that doesn't pass waits until a column the rule reads changes.

Turn it on with the **Auto-run** checkbox in the drawer (it turns on with the full run, not the 5-row test), or from the column menu with **Turn On Auto-run**. The column has to have run once first.

Each auto-run has a daily cap:

- **An enrichment:** a dollar cap per column, $5 a day by default and never above your daily limit. The daily limit for all enrichments still applies. A job billed on your own provider key at treg has no cap here, since your provider bills it. If you set one anyway, it stops the column once treg's own charges for it reach the cap.
- **An HTTP API column:** a number of rows a day, 500 by default. Each row sends a real request (for example, adding a lead to a sequencer), and only when every column the request uses is filled.

Both reset at midnight UTC.

Auto-runs can chain: an HTTP API column can read what an enrichment fills, and so on. When a run will set off other auto-runs, its confirm says so before you start it. When you import a CSV into a sheet with auto-run on, the import shows what auto-run will do with the new rows and lets you pause auto-run for that import.

In the auto-run settings, **Wait N seconds after a row's last change** (0 to 600, default 0) holds a row back until nothing has written to it for that long, so a row someone is still filling in, or that a webhook fills in parts, runs once it's done.

While auto-run is on, the sheet header shows **Auto-run on**. Click it to see each auto-run and to pause or resume them all; with every one paused it shows **Auto-run: manual**. **Resume all auto-runs** asks what the rows added or changed while paused do: **Run the rows that waited** (as a column's own Resume does), **Keep existing results** (only the waiting rows whose cell is empty run) or **Continue without running them** (only rows added or changed from now on run). In the column's auto-run settings, **Pause** keeps the rows added meanwhile and runs them when you resume; **Turn off** skips them, and turned on again it starts from the rows there then.

Auto-run can also pause by itself, and says why on the column header: its cap or the daily limit (it goes on after midnight UTC, or raise the cap), no treg or OpenRouter key (it goes on once you add one), treg unreachable or your balance empty (it tries again a few minutes later), a waterfall's AI step out of OpenRouter credits (it goes on when you resume it, or by itself once OpenRouter reports credits for the key), OpenRouter refusing a waterfall's AI step, such as a key or a model it doesn't take (it goes on when you resume it or save an OpenRouter key), or a column it reads was deleted (it waits until a column by that name is back).

## The answer panel and adding fields

Click a filled cell of an enrichment column (its status column or an output) to open the answer panel. It shows:

- What the row's status says, and what the row cost from your treg balance.
- **Found by**: the provider that found it, and whether it ran on treg's key, your own key or a free route.
- Each step Cubex took (for Verified work email: the guess, each find and each check) and the providers treg tried, with what each one said and cost.
- **Result**: the row's cells.
- **Full answer**: everything treg returned that Cubex kept, as a tree you open and close.

Next to any value in the full answer, **Add as column** adds a new column filled from the answers you already have, for every row. It's free: no new calls to treg. Its cells show ⏳ until every row is filled, rows whose answer lacks that value stay empty, and later runs of the column fill it too.

**Rerun this row** calls treg again for that row, and it costs again. **Copy diagnostics** copies the run, the row and each treg call id with its status and cost. treg's call ids are what treg's Activity page and treg's support use to look a call up.

HTTP API columns have the same panel (minus cost and providers): click a filled cell of the column to see the response it stored, and **Add as column** works there too.

The panel opens beside the grid as soon as you click, and the grid stays in use: click another cell to see its answer, double click a cell to edit it, and press Escape or × to close the panel. A waterfall cell's steps open the same way.

The tree shows big answers a part at a time, so even a reply of several MB opens at once: a list or an object shows 100 entries, with **Previous** and **Next** for the rest, and its count (`5,000 items`, `12 fields`) next to its bracket. Long text shows its start, and **show more** adds more. Characters you couldn't otherwise see, or that would turn the text around them right to left, show the way JSON writes them (`\n`, `\u202E`). Click a key or a value to copy its JSONPath (like `$.results[3].email`), to use in an HTTP API column's fields or a webhook mapping. A key that isn't a plain word is written in brackets (`$["@odata.nextLink"]`, `$.data["first name"]`), with any character you couldn't see written the way JSON escapes it, and Cubex reads it back as exactly that key. Typing a path by hand, write a quote in a key as `\"` and a backslash as `\\`. On a plain-HTTP install, where the browser can't copy, the path shows in a box to copy by hand.

## Stored answers and disk space

To make the answer panel and **Add as column** work, Cubex keeps each row's answer in its database:

- treg's result fields and its notes about the call, whole.
- The provider's own raw data, trimmed to 16 KB per answer (the largest parts go first; the panel says what was left out). Operators can change the size with `ENRICH_STORED_RAW_MAX_BYTES`.

That adds up on big sheets, so Cubex trims it in two ways:

- **When a row is enriched again**, Cubex removes the raw data from that row's older answers in the background. The newest answer keeps it. Result fields always stay.
- **By hand**: **Settings → Enrichment** shows "Stored answers: 1.2 GB in 12,345 answers, counted 5 minutes ago". It's counted in the background: again when you open Settings and the last count is over an hour old, and after each prune. **Prune details older than 90 days** removes the raw data from answers of enrichment runs that ended over 90 days ago. It asks you first, and it can't be undone: values that were only in the raw data can't become columns afterwards. Cells, result fields and the answer panel keep working, and the panel says when an answer's raw data was removed.

The answer of a single provider (not a waterfall) is all raw data, so neither kind of pruning touches it; it's only trimmed to 16 KB when stored.

Deleting a row deletes its stored answers. Cubex keeps its record of what each call cost (about 100 bytes a call) so your spending history stays right.

**Making the database file smaller.** Pruned space is reused for new data, but the database file doesn't shrink on its own. To shrink it, compact it while Cubex is stopped. You need free disk space about the size of the database. With the one-line installer:

```bash
cubex stop
~/.cubex/app/scripts/backup-cubex-db.sh ~/.cubex/data/cubex.db ~/cubex-before-compact.db
sqlite3 ~/.cubex/data/cubex.db 'VACUUM;'
cubex start
```

The second line takes a backup first ([Your data and backups](configuration.md#your-data-and-backups) has more), and the third compacts the file. It can take a few minutes on a big database. `sqlite3` comes with macOS; on Ubuntu or Debian, install it with `sudo apt install -y sqlite3`. When Cubex is running again and your sheets look right, delete the backup copy if you need the space.

## Using enrichments from an agent

Connected agents can do all of this over MCP or the REST API: search for a job, estimate it, run it on 5 rows, add list results as rows, add columns from stored answers, and turn auto-run on or off. The access token needs the `run` scope to start runs. The tools and their answers are in [docs/mcp.md](mcp.md#enrichments).

Try asking:

- "Find a verified work email for everyone in Leads, using Name and Website. Show me the estimate first, then run 5 rows and show me what came back."
- "Add the people at each company in Accounts to a new sheet called People, 10 per company. Try 5 companies first and show me which fields come back."
- "Keep finding work emails for new rows in Leads automatically, up to $5 a day."

## Privacy and your data

- **What goes where.** Enrichment calls go only to treg.to, and only once you've saved a treg key. The one exception is the results file of a [tool that answers later](#tools-that-answer-later), downloaded from the link treg gives, with nothing from your sheet and without your key. Each call sends the values of the columns you mapped as inputs for that row, nothing else from the sheet. treg and the providers it routes to process those values. Opening **Enrichment** also reads treg's catalog, including what you type in its search box, with no row data.
- **What treg keeps.** treg can keep requests and answers to serve repeat lookups. Cubex has no setting that stops it. Read treg's [privacy policy](https://treg.to/privacy) and [terms](https://treg.to/terms) before you send personal data.
- **Attribution.** Every call says it comes from Cubex (an `X-Treg-Client: cubex` header), so treg can see the traffic is from Cubex.
- **Your key.** The treg key is stored encrypted with the `.encryption-key` file in Cubex's data directory and is never shown again. If that file is lost, you enter the key again.
- **Your responsibility.** Enrichments often handle personal data, such as names, emails and phone numbers. You're responsible for having a lawful reason to process it and for how you use the results.
- **Proxies.** Cubex can't send these calls through an HTTP proxy. The server needs direct outbound internet access to treg.to.

## Known limits

- **Speed.** A run enriches 20 rows at once (agents can set 1 to 100 with `concurrency`) and starts the next row as soon as one finishes, so a slow row doesn't hold up the others. A waterfall row takes as long as the providers it asks. Each running row sets aside its max per row against the daily limit and the run limit, so a high max per row or a low limit means fewer rows at once.
- **Provider rate limits.** treg passes each provider's own limit through and doesn't publish it. In a waterfall, a provider that answers "429 Too Many Attempts" goes straight to the next one; after three in a row, the run leaves that provider out for 5 minutes, then asks it again. When no provider is left (a single tool, or a waterfall where every provider answered 429), the row waits and asks again at no cost, up to 5 times over a few minutes by default. **Retries on rate limits** (in the Enrichment drawer's **Rows and limits**, or the Waterfall drawer's **Options**) sets 0 to 10: a waterfall counts them per step, each step and check on its own, and a verified email row's finds and checks share one count. If it still can't get through, it fails with each provider's own answer, for example `❌ Every provider failed for this row (not charged): ContactOut answered 429: Too Many Attempts.`, and a rerun of failed rows later can work. Some free providers on treg's own key are shared by everyone who uses treg: ContactOut's free email check takes about 20 calls a minute in all, so run it with a low concurrency, put another checker behind it, or connect your own ContactOut key at treg. `get_run` (action `status`) shows what each provider did.
- **Cancelling** throws away answers still in flight (up to the run's rows at once), and their cost still counts. Those rows, like every row the run hadn't reached, get back what they held before the run; rows it answered keep their new answers. A later rerun of those rows gets them back for free when treg kept them; treg keeps single-provider answers, not waterfall ones.
- **Pausing and resuming** replays answers treg already charged for, for free. The exception is calls on your own provider key at treg to a single provider, which can be sent to your provider again.
- **Replays last 24 hours and belong to one treg key.** After a longer pause, rows that were in flight get their answers back for free when treg kept them (single-provider answers, not waterfall ones). Otherwise, and after switching to another treg key, those rows can be paid for again.
- **No cost shown for some calls.** Calls on your own provider key and free routes carry no cost from treg, so the drawer shows no cost for them and the answer panel says none was reported.
- **Runs share the daily limit.** Before rows start, Cubex sets aside the most they can cost, so enrichments running at the same moment can't pass the limit together. A run that finds the rest of the day set aside waits for the other runs' rows to finish, then goes on or pauses at the limit.
- **Your treg balance** as Cubex shows it includes amounts on hold for calls in flight, and can lag behind treg.
- **Unconfirmed calls.** If treg doesn't confirm a call (it keeps saying the first call with that key is still running), the run waits up to 15 minutes, then pauses: "treg hasn't confirmed a call for 15 minutes. Resume later to ask again; a call it finished is never charged twice." An auto-run asks again about every 20 minutes. Meanwhile the column counts as busy: renaming or deleting it, sorting the sheet, or another run on it waits.
- **Internet access.** Enrichments need outbound access to treg.to, and tools that answer later with a file also to the provider's file host.

## Troubleshooting

A run that pauses by itself says why in the drawer, with the fix next to it. The usual reasons:

| What it says | What to do |
|---|---|
| The run reached its spend limit | That's **Stop the run at**. Raise it in the drawer and resume. |
| Today's enrichment limit is reached | The daily limit for all enrichments. Raise it in the drawer or in **Settings → Enrichment**, or resume after midnight UTC. |
| Your treg balance ran out | [Top up at treg](https://treg.to/app#billing), then **Resume**. If auto top-up is on at treg, its cooldown or monthly cap may be holding it. |
| No treg key | Add one in **Settings → Enrichment**, then **Resume**. |
| treg rejected the key, or treg needs a team API key | Create a team API key in treg (your team, then API keys) and save it in Settings. A personal login token doesn't work. |
| Can't reach treg | Check the server's internet connection, then **Resume**. On a server, check that outbound HTTPS to treg.to is allowed. |
| treg is too busy right now | Resume in a few minutes. |
| Your treg team's daily cap is reached | That cap is set at treg (Team settings), not in Cubex. Change it there or wait for it to reset. |
| Your treg team only allows one provider, or the tool needs your own key or a connected account at treg | A rule of your treg team. Change it at treg, or pick another provider or job. |
| treg hasn't confirmed a call for 15 minutes | Resume later. A call treg finished is never charged twice. |
| The sheet it adds to is full | A list job's destination sheet hit its row limit. Make room there, then **Resume**. |

If a row's result looks wrong, open its answer panel to see which providers were tried and what each said. To ask treg about a call, click **Copy diagnostics** and send the call ids to treg, or look them up on treg's Activity page.
