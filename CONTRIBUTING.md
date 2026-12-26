# Contributing to Cubex

Thanks for helping. Bug reports and ideas are welcome as GitHub issues. For anything bigger than a small fix, open an issue first so we can agree on the approach before you write the code.

## Development

Needs Node.js 24.7 or newer. Everything below works the same on Windows, macOS and Linux.

```bash
npm install
npm run dev          # client on :3000, server on :3002, both hot-reload
npm run typecheck    # server + client
npm run test:unit    # fast tests, no server (npm run test:unit -- lookup: only those test files)
E2E_SPEC=lookup npm run e2e    # the end-to-end specs for one area (a name or a spec path)
npm run e2e:all                # the full browser + API suite, in 3 parts at once
```

In PowerShell, set the variable first and clear it after (it stays set for the whole window, and a leftover
`E2E_SPEC` would quietly shrink `npm run e2e:all`): `$env:E2E_SPEC='lookup'; npm run e2e; Remove-Item Env:E2E_SPEC`.

Each unit test file gets 300 seconds. A file still running then fails by name, and it and every process it started
are stopped. On a slow machine, give more with `UNIT_FILE_TIMEOUT_S=600 npm run test:unit`, or in PowerShell
`$env:UNIT_FILE_TIMEOUT_S='600'; npm run test:unit; Remove-Item Env:UNIT_FILE_TIMEOUT_S`.

Up to 4 unit test files run at once, each printing its output when it ends. A file that measures time (it, or a helper
file it uses, mentions a clock such as `performance` or `Date.now`) runs after them, alone on the machine, so nothing
slows what it times. A test that must be alone for another reason says so in a comment: `unit-runner: alone`.
`UNIT_JOBS=1 npm run test:unit` runs every file alone, in order.

CI splits the unit tests over 3 runners on each platform and the end-to-end tests over 4, evenly by the times in
`tests/times.json`. When the parts end far apart, `node scripts/unit-times.mjs <CI run> <E2E run>` writes it again.
`UNIT_SHARD=2/3 npm run test:unit` runs the same files as the second runner, or in PowerShell
`$env:UNIT_SHARD='2/3'; npm run test:unit; Remove-Item Env:UNIT_SHARD`.

To show that a test catches what it is for, `node scripts/unit-faults.mjs faults.json <test name>` puts one fault at a
time into a copy of your checkout, 4 copies at once, and says for each whether the test caught it, missed it, or shows
nothing (`BROKEN`: the changed file can't even be read). For a test that measures time, set `FAULTS_JOBS=1`. The
script's first lines say what goes in `faults.json`.

The end-to-end runner builds only what changed: the server or the client is kept when its sources and built files are
exactly those of its last build. After editing a package in `node_modules` by hand, delete `client/dist` or
`server/dist`: that change isn't seen. `npm run e2e -- --no-build` skips even that check.

The end-to-end suite needs Playwright: run `npm install --no-save @playwright/test`, then `npx playwright install chromium`.

The whole unit suite and `npm run e2e:all` each fill a computer for many minutes, so they take turns: a second one,
from any checkout, waits for the first and says so. `CUBEX_HEAVY_TESTS=now` runs without waiting.

Stack: Express and SQLite (better-sqlite3) on the server, React, Vite and AG Grid in the browser, Sidequest for background runs. Runs, autosave and column handling rely on rules that the comments at the top of those files explain; read them before changing anything there. How a release is cut: [docs/releasing.md](docs/releasing.md).

## Before you open a pull request

- Run `npm run typecheck` and `npm run test:unit`, plus the end-to-end specs for the area you changed.
- Keep each pull request to one change, and say in plain words what it lets someone do.
- A change to the MCP server (`/mcp`, `server/src/mcp/`) follows the current revision of the spec at
  [modelcontextprotocol.io](https://modelcontextprotocol.io/specification) and uses nothing on that revision's
  Deprecated list. The pull request names the revision, and says how each MUST and SHOULD it touches is met (or
  why it doesn't apply).

## Contributor agreement

Cubex is licensed under the [AGPL-3.0](LICENSE). By opening a pull request, you agree that:

1. You wrote the contribution yourself, or you have the right to submit it under these terms.
2. Your contribution is licensed under the AGPL-3.0, like the rest of Cubex.
3. You also give Gurmohit Ghuman a permanent, worldwide, free, non-exclusive and irrevocable right to use, copy, change, share and relicense your contribution, including under licenses other than the AGPL-3.0.

You keep the copyright to your work. Point 3 means Cubex's license can change in the future, and Cubex can be offered under other terms, without asking every contributor first.
