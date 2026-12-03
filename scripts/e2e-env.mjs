// The settings scripts/e2e-harness.mjs gives the mock treg, the server and the specs: a throwaway data
// dir, secrets the server generates there, and short timings so specs don't wait. A value already in
// the environment wins, except the data paths and secrets.
import path from 'node:path';

export function testEnv(env, { testDir, port, tregBase, receiverPort }) {
  return {
    ...env,
    DB_PATH: path.join(testDir, 'cubex-e2e.db'),
    JOBS_DB_PATH: path.join(testDir, 'jobs-e2e.db'),
    // Empty, so a server/.env can't supply them: the server generates both on first boot inside
    // the test dir, which exercises that path on every run.
    JWT_SECRET: '',
    APP_ENCRYPTION_KEY: '',
    // Webhook URLs come back absolute, so specs can POST to them directly.
    PUBLIC_URL: `http://localhost:${port}`,
    // Specs sign in (and deliberately fail sign-ins) far more often than a person does; lift the
    // instance-wide failed-attempt budget for the harness only.
    LOGIN_RATE_MAX: env.LOGIN_RATE_MAX || '100000',
    // Enrichments talk to a mock treg (tests/mock-treg), never the real treg.to, except in the live
    // smoke. TREG_BASE_URL is an operator setting (never user input); specs drive the mock's state
    // through E2E_TREG.
    TREG_BASE_URL: tregBase,
    // Auto-run looks for rows to fill every half second here (15 s by default), and specs move
    // "today" forward through this file to test daily caps (lib/clock.ts).
    AUTORUN_SWEEP_MS: env.AUTORUN_SWEEP_MS || '500',
    // Setups being used move on to their next step this often (3 s in production).
    SETUP_SWEEP_MS: env.SETUP_SWEEP_MS || '500',
    AUTORUN_USER_YIELD_MS: env.AUTORUN_USER_YIELD_MS || '6000',
    // List results become rows on this beat (5 s in production).
    ENRICH_LIST_DRAIN_MS: env.ENRICH_LIST_DRAIN_MS || '500',
    // Older answers of rows enriched again are pruned on this beat (30 s in production).
    ANSWER_PRUNE_SWEEP_MS: env.ANSWER_PRUNE_SWEEP_MS || '500',
    // Enrichment runs take 5 rows at once here (20 in production): the limit, pause and cancel specs
    // need rows still waiting when they act on a run of a few rows.
    ENRICH_DEFAULT_CONCURRENCY: env.ENRICH_DEFAULT_CONCURRENCY || '5',
    // A run's brake pauses at once here, without the waits a run sits out first in production (those are
    // unit-tested: tests/unit/run-brake-waits.test.ts), so the paused-run specs pause where they expect.
    RUN_BREAKER_WAITS: env.RUN_BREAKER_WAITS || '0',
    // Many specs run AI columns on a fake OpenRouter key: free, fast failures row by row. In production a refused
    // key pauses the run after its first row; here after 5, as any failure in a row, so those runs still finish
    // (tests/unit/run-brake-waits.test.ts checks the first-row pause).
    RUN_BREAKER_ACCOUNT_FAILURES: env.RUN_BREAKER_ACCOUNT_FAILURES || '5',
    CUBEX_TEST_CLOCK_FILE: path.join(testDir, 'test-clock'),
    // Every MCP tool result must fit its outputSchema exactly: a key the schema doesn't name fails the call
    // (server/src/mcp/output-schema.ts). Always.
    CUBEX_TEST_STRICT_OUTPUT: '1',
    // The running version comes from a folder laid out like an install (lib/cubex-version.ts: app/
    // .cubex-version, install.env), empty until a spec writes them, and the release check asks the specs'
    // receiver, never GitHub (services/release-check.ts). Both always.
    CUBEX_TEST_HOME: path.join(testDir, 'install'),
    RELEASE_CHECK_URL: `http://127.0.0.1:${receiverPort}/repos/gurmohitghuman/cubex/releases/latest`,
    // "Check now" asks again at once here (after a minute in production), so a spec can ask several times.
    RELEASE_CHECK_NOW_MIN_MS: env.RELEASE_CHECK_NOW_MIN_MS || '1',
    // HTTP column retries and run webhook notices wait less here (1 s and 10 s first waits in
    // production), and run webhooks are sent on a faster beat.
    HTTP_RETRY_BASE_MS: env.HTTP_RETRY_BASE_MS || '100',
    RUN_HOOK_RETRY_BASE_MS: env.RUN_HOOK_RETRY_BASE_MS || '300',
    RUN_HOOK_SWEEP_MS: env.RUN_HOOK_SWEEP_MS || '200',
    // Runs leave the queue on a faster beat here (the Sidequest worker looks every 1 s in production).
    SIDEQUEST_POLL_MS: env.SIDEQUEST_POLL_MS || '100',
    // A run parked behind a paused run looks again after 2 s here (30 s in production, lib/run-park.ts), so a
    // spec that resumes the paused one doesn't wait out the rest.
    RUN_PARK_PAUSED_MS: env.RUN_PARK_PAUSED_MS || '2000',
    // Jobs of tools that answer later are checked every half second to a second here (15 s to 10 min in
    // production, held to the tool's own interval). A charge treg hasn't settled by delivery is asked about
    // again by the settle sweep two minutes later, which no spec waits for.
    ENRICH_ASYNC_FIRST_CHECK_MS: env.ENRICH_ASYNC_FIRST_CHECK_MS || '500',
    ENRICH_ASYNC_MIN_CHECK_MS: env.ENRICH_ASYNC_MIN_CHECK_MS || '500',
    ENRICH_ASYNC_MAX_CHECK_MS: env.ENRICH_ASYNC_MAX_CHECK_MS || '1000',
    // Specs reach a receiver they start on 127.0.0.1 through the real outbound path (SSRF guard
    // included) via names under .cubex-e2e.invalid (tests/e2e/net-shim.cjs).
    E2E_RECEIVER_PORT: receiverPort,
  };
}
