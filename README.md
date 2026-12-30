<p align="center">
  <img src="client/public/cubex.svg" alt="Cubex logo" width="120">
</p>

<h1 align="center">Cubex</h1>

<p align="center">
  <strong>A self-hosted alternative to <a href="https://www.clay.com">Clay</a> that your AI agent can run for you.</strong>
</p>

<p align="center">
  A spreadsheet where a column can be an AI prompt, an API call or an enrichment, run with your own keys instead of credits.<br>
  Connect Claude Code, Cursor, Codex or Claude Desktop over MCP and ask for the work in plain words.
</p>

<p align="center">
  <a href="https://github.com/gurmohitghuman/cubex/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/gurmohitghuman/cubex?label=release&color=3a3a3a"></a>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-blue"></a>
  <a href="#install"><img alt="Self-hosted on macOS, Linux, Windows or Docker" src="https://img.shields.io/badge/self--hosted-macOS%20%7C%20Linux%20%7C%20Windows%20%7C%20Docker-555"></a>
  <a href="docs/configuration.md#your-data-and-backups"><img alt="Your data in one SQLite file" src="https://img.shields.io/badge/data-one%20SQLite%20file-003B57?logo=sqlite&logoColor=white"></a>
</p>

<p align="center">
  <a href="#install"><strong>Install</strong></a> ·
  <a href="#how-it-works"><strong>How it works</strong></a> ·
  <a href="docs/guide.md"><strong>Using Cubex</strong></a> ·
  <a href="docs/mcp.md"><strong>Agents and API</strong></a> ·
  <a href="docs/enrichments.md"><strong>Enrichments</strong></a> ·
  <a href="docs/self-hosting.md"><strong>Run it on a server</strong></a>
</p>

<p align="center"><strong>Works with your agent over MCP</strong></p>
<p align="center">
  <a href="docs/mcp.md" title="Claude Code and Claude Desktop"><img alt="Claude Code and Claude Desktop" src=".github/logos/claude.svg" height="32" align="middle"></a>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
  <a href="docs/mcp.md" title="Cursor"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/logos/cursor-for-dark.svg"><img alt="Cursor" src=".github/logos/cursor-for-light.svg" height="32" align="middle"></picture></a>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
  <a href="docs/mcp.md" title="Codex by OpenAI"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/logos/openai-blossom-white.svg"><img alt="Codex by OpenAI" src=".github/logos/openai-blossom-black.svg" height="64" align="middle"></picture></a>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
  <a href="docs/mcp.md" title="Model Context Protocol: any MCP client"><img alt="Model Context Protocol: any MCP client" src=".github/logos/mcp.svg" height="32" align="middle"></a>
</p>

<p align="center"><strong>Fills columns with</strong></p>
<p align="center">
  <a href="https://openrouter.ai" title="OpenRouter: 300+ AI models"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/logos/openrouter-volt.svg"><img alt="OpenRouter: 300+ AI models" src=".github/logos/openrouter-grape.svg" height="32"></picture></a>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
  <a href="docs/enrichments.md" title="treg.to: enrichments"><img alt="treg.to: enrichments" src="client/public/treg.svg" height="32"></a>
</p>

![Claude Code connected to Cubex over MCP: asked to score 16 companies for fit with a usage-based billing product, it adds Fit and Why columns, tries 3 rows, runs the rest while the sheet fills in, and reports the top 3](docs/media/cubex-agent.gif)

Import a CSV, then add columns that fill themselves row by row. Do it by clicking in the browser, or tell your agent:

> "Import leads.csv into a new table called Leads. Add an AI column that scores each company 1 to 10 for fit, using /company and /domain. Try it on 5 rows, show me the results, then run it on the rest and tell me how many scored 8 or more."

- **AI columns.** A prompt for each row that uses other columns, on any of 300+ models through your own [OpenRouter](https://openrouter.ai) key.
- **HTTP API columns.** Call any JSON API once per row and turn fields of the answer into columns.
- **Enrichments.** Work emails, phone numbers, and person and company data through [treg.to](https://treg.to), within limits you set.
- **Waterfalls.** One value per row from several sources in turn (your other sheets, treg tools, AI prompts, your own APIs), paying only for the steps a row reaches.
- **Ready-made tables.** Find local businesses on Google Maps, find the companies hiring for roles you name, check whether AI engines name your brand, or research social posts: a table set up in one step, with the cost shown before anything is paid for.
- **Clean data, free.** Fix names, split first and last names, drop Inc and LLC from company names, check emails, turn websites into domains and format phone numbers, with no AI and no credits.
- **Formulas, free.** Work a column out from each row with a JavaScript formula: pick the work email out of an API response, join names, do math. Describe it and AI writes the formula once; every row after that costs nothing.
- **Lookups, free.** Bring values from another sheet: a company's industry onto its people, whether a lead is already in another list, how many orders match. Match whole values or text inside them.
- **Setups and schedules.** Save a chain of filled columns once, then build the same columns on a new client's sheet in one go. Run a sheet's columns again every day, week or month, within a spending limit you set.
- **Remove duplicates, free.** Find rows that repeat an email, a domain, a phone number, a company or any columns you pick, see them before anything goes, and keep the first, last or most filled-in row of each. Or keep it that way: auto-dedupe keeps one row per key as rows arrive from a webhook, an import or an agent.
- **Webhooks.** Every JSON event sent to a sheet's secret URL becomes a new row. A busy webhook sheet can keep just its newest rows.
- **Agent access (MCP).** Your agent can do the work for you, with only the permissions you give it. There's also a REST API.
- **A real spreadsheet underneath.** Several sheets per table, CSV import and export, sort, filters, saved views, search across every row, up to a million rows per sheet.
- **A trash and a history.** Deleted rows, sheets and tables wait 30 days in the trash, ready to restore. Each sheet's History shows what changed and who changed it: you in the app, or which agent.

**Your data stays on your machine,** in one SQLite file. Cubex only calls OpenRouter, the APIs you set up, treg.to, and GitHub once a day for the latest release ([what it sends, and when](docs/configuration.md#what-cubex-connects-to)).

## Install

On macOS (13.5 or newer) or Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/gurmohitghuman/cubex/main/install.sh | bash
```

On Windows 10 or 11, in PowerShell (no administrator rights needed):

```powershell
irm https://raw.githubusercontent.com/gurmohitghuman/cubex/main/install.ps1 | iex
```

Each release comes already built, so the installer only downloads it and sets it up: it usually takes about a minute. Everything goes into `~/.cubex` (on Windows, `%LOCALAPPDATA%\cubex`), including a private copy of Node.js, so your own Node, if you have one, is never used or changed.

Only this computer can open Cubex until you change that. To open it from other devices on your network, add `--public`. The installer then generates your password and prints it:

```bash
curl -fsSL https://raw.githubusercontent.com/gurmohitghuman/cubex/main/install.sh \
  | bash -s -- --public
```

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/gurmohitghuman/cubex/main/install.ps1))) --public
```

- **On a server reachable from the internet,** keep the default and put HTTPS in front. [Run Cubex on your own server](docs/self-hosting.md) walks through it step by step.
- **More options:** it installs the latest [release](https://github.com/gurmohitghuman/cubex/releases). `--ref main` follows the newest code instead and builds it on your computer, which takes a few minutes and about 1.5 GB of free memory. `--port` and `--dir` change the port and the folder, and `--help` lists everything.
- **Coolify, Docker or from source:** see [Other ways to run Cubex](docs/other-ways-to-run.md).

## Get started

1. Open http://localhost:3002. **Whoever opens Cubex first chooses the password,** unless `INITIAL_PASSWORD` is set (`--public` sets it for you).
2. For AI columns, create a key at [openrouter.ai/keys](https://openrouter.ai/keys) (OpenRouter bills you directly for what your runs use). Add it and pick a default model in **Settings → AI**. Cubex never picks a model for you.
3. For enrichments and ready-made tables, add a treg team API key in **Settings → Enrichment**. The [enrichments guide](docs/enrichments.md) walks through it.

Want to look around first? Click **Try with sample data** on the empty Tables page or in **New table**. Cubex makes a table of 25 made-up leads, at `.example` addresses so none of them is a real person or company, with a few messy values on purpose. A clean column and a formula column are already filled, for free, and a card above the grid shows the duplicate hiding in the list. The AI column is set up but not run: pick your model and try it on 5 rows. Delete the table when you're done; it goes to the trash like any other.

There's one account and no email, so there's no reset link. If you forget the password, run `cubex reset-password` on the computer Cubex runs on. Changing or resetting the password signs out every browser.

Cubex keeps running in the background and starts again after a restart. The `cubex` command does the rest:

| Command | What it does |
|---|---|
| `cubex status` | Whether Cubex is running, its address and version |
| `cubex open` | Open Cubex in your browser |
| `cubex update` | Update to the latest release; your data and settings are kept. **Settings → Account → Version** has a button for the same |
| `cubex reset-password` | Choose a new password |

Stop, start, logs, rollback, uninstall and the rest: [the cubex command](docs/guide.md#the-cubex-command).

## How it works

Each part below is short. [Using Cubex](docs/guide.md) has every feature step by step.

![A Cubex sheet of 16 companies: an AI column says what each one sells, and description, public repos and followers come from the GitHub API](docs/media/cubex-sheet.png)

### Import

Create a table, then import a CSV or start typing. A sheet holds up to a million rows.

![Importing a CSV of 16 companies from the Tables page](docs/media/cubex-import.gif)

### AI columns

Click **AI Column**, name it, and write what you want. Type `/` to use another column's value. Try it on 5 rows, check the answers, then run it on the rest. Start from a ready prompt, turn on web search, fill several columns from one answer, or run only the rows that pass a rule. Cells fill in live, and a run can be paused, stopped, retried or undone. [More about AI columns](docs/guide.md#ai-column).

![Adding an AI column that says what each company sells from /company and /website, trying it on 5 rows, then running it on every row](docs/media/cubex-ai.gif)

### HTTP API columns

Click the arrow next to **AI Column**, then **HTTP API**, and describe the request, with `{{column}}` where the row's value goes, or paste a cURL command. Try it on 5 rows, click the fields of the answer you want as columns, then run it on every row. Saved API keys are stored encrypted, and requests can't reach your own network. [More about HTTP API columns](docs/guide.md#http-api-column).

![Adding an HTTP API column that calls the GitHub API for each company and saves the description, public repos and followers as columns](docs/media/cubex-http.gif)

### Enrichments and waterfalls

**Enrichment** looks things up for each row through [treg.to](https://treg.to) with your own treg key: verified work emails, phone numbers, and person and company data. You see the cost before each run, and every run stops at the limits you set. A **waterfall** fills one value, such as a work email, by trying sources in order, cheapest first: a lookup in a list you already have, treg tools, an AI prompt or your own API. The next step runs only on the rows the last one missed. [Enrichment](docs/guide.md#enrichment) · [Waterfall](docs/guide.md#waterfall) · [Enrichments guide](docs/enrichments.md)

### Ready-made tables

Click **New table** and start from a table that's already set up. Each runs on your treg key and shows its cost before anything is paid for.

- **[Find local businesses](docs/guide.md#find-local-businesses):** the businesses in a place from Google Maps, with their emails, socials and reviews.
- **[Find companies hiring](docs/guide.md#find-companies-hiring):** a table of the companies hiring for the roles you name, and what's new at each check.
- **[Check AI visibility](docs/guide.md#ai-visibility):** ask AI engines your buyers' questions and see whether they name you.
- **[Research social posts](docs/guide.md#research-social-posts):** the posts on a topic that did well, why they work, and who made them.

![Finding coffee roasters in Portland, Oregon: the search adds 100 businesses from Google Maps, then Research adds each one's email (blurred here) and social links, with the cost shown first](docs/media/cubex-local.gif)

### Clean data, formulas and lookups

These columns are free: no AI runs and nothing is sent anywhere. Click **+ Add Column**:

- **[Clean data](docs/guide.md#clean-data)** tidies a column into a new one: names, company names, emails, domains, phone numbers and garbled text.
- **[Formula](docs/guide.md#formulas)** works a value out of each row with one line of JavaScript. Describe it and AI writes the formula once.
- **[Lookup](docs/guide.md#lookups)** brings values from another sheet, matched on a column of this row.

<img src="docs/media/cubex-free-columns.png" alt="The Add Column dialog: an empty column, Clean data, Formula and Lookup, each free" width="500">

### Your rows

[Remove duplicates](docs/guide.md#remove-duplicates) by email, domain, phone or any columns, or let [auto-dedupe](docs/guide.md#auto-dedupe) keep them out as rows arrive. [Filter](docs/guide.md#filters) by text, numbers, dates or a run's state, save [views](docs/guide.md#views), and [search](docs/guide.md#search) every row. Deleted rows, sheets and tables wait 30 days in the [trash](docs/guide.md#trash-and-history), and each sheet's History shows who changed what.

### Doing it again

Save a chain of columns as a [setup](docs/guide.md#setups) and build the same columns on the next sheet in one go. Run a sheet's columns on a [schedule](docs/guide.md#scheduled-reruns). Turn a sheet into a [webhook](docs/guide.md#webhook) and every JSON event becomes a row, and a [run webhook](docs/run-webhooks.md) tells your own scripts when a run finishes.

![Creating a webhook on an empty sheet, picking fields from a test event, then five new signups arriving as rows](docs/media/cubex-webhook.gif)

### Agents (MCP)

Create an access token in **Settings → Agent access**. The page shows the setup command for your agent, with your address and token filled in. For Claude Code it's one line:

```bash
claude mcp add --scope user --transport http cubex http://localhost:3002/mcp \
  --header "Authorization: Bearer cubex_pat_..."
```

Then ask for the work in chat:

- "Call `https://api.example.com/people?email={{email}}` for each row and add the job title and LinkedIn URL as columns."
- "The last run left some cells blank. Show me why, then re-run only those rows."
- "Export the rows where Status is Qualified, with just Email and Company."

Give each token only the scopes it needs (`read`, `write`, `run`, `secrets`), so an agent can be read-only, and a **spend cap** to limit what it can spend on AI and enrichments. Setup for Cursor, Codex, VS Code and Claude Desktop, the REST API and the full list of tools are in the [agents and API guide](docs/mcp.md); scopes and spend caps are in [Using Cubex](docs/guide.md#agents-mcp).

**The Cubex plugin** for Claude Code, Codex and Cursor adds the connection and skills for the common jobs: onboarding, cleaning and deduping a list, fixing failed rows, enriching with cost control, tracing where a value came from and checking limits. Any other agent connected to Cubex can load the same skills with `get_tool_guide`. Paste this into your agent:

```text
Set up Cubex by following https://raw.githubusercontent.com/gurmohitghuman/cubex/main/docs/agent-plugin.md
```

See the [plugin guide](docs/agent-plugin.md).

## Guides

| Guide | What's in it |
|---|---|
| [Using Cubex](docs/guide.md) | Every feature step by step: the columns, ready-made tables, duplicates, filters and views, setups, schedules, webhooks, the trash and the `cubex` command |
| [Run Cubex on your own server](docs/self-hosting.md) | From a new Linux server to Cubex on your domain: HTTPS, nightly backups, updates, keeping it safe |
| [Other ways to run Cubex](docs/other-ways-to-run.md) | Coolify, Docker, and running from source |
| [Settings and your data](docs/configuration.md) | Every setting, where your data lives, backups, and what Cubex connects to |
| [Performance](docs/performance.md) | Measured times and memory on a sheet with a million rows |
| [Enrichments](docs/enrichments.md) | treg keys, jobs, costs and limits, auto-run, stored answers |
| [Webhooks](docs/webhooks.md) | Setting one up, reaching it from outside, what it accepts, keeping it safe |
| [Run webhooks](docs/run-webhooks.md) | A signed notice when a run finishes: setting one up, checking the signature, delivery and retries |
| [Agents and API](docs/mcp.md) | MCP setup for each agent, every tool, the REST API and its [OpenAPI document](docs/mcp.md#openapi-document) |
| [Agent plugin](docs/agent-plugin.md) | The Cubex plugin for Claude Code, Codex and Cursor: setup from one prompt, and its skills |
| [Contributing](CONTRIBUTING.md) | Development setup, tests, and the contributor agreement |

## License

Cubex is open source under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0). Copyright (C) 2026 Gurmohit Ghuman.

- You can use Cubex for free, host it yourself, use it in your business and run it for your clients.
- You can change it. If you let other people use a changed version, including over the web, you have to give them the source code of your version under the same license.
- The license covers the code, not the Cubex name or logo. If you share a changed version, give it its own name so people don't mistake it for Cubex.

Other names and logos in this README belong to their owners: Clay to Clay Labs, Inc., Claude and Claude Code to Anthropic, Cursor to Anysphere, Codex and the OpenAI logo to OpenAI, and OpenRouter to OpenRouter, Inc. The same goes for the Model Context Protocol and treg.to logos. The logos are shown only to say which tools Cubex works with. Cubex isn't affiliated with or endorsed by any of them.
