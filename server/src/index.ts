// Over 200 lines: the boot sequence (env, middleware, routes, resumed jobs) reads top to bottom as one piece.
import dotenv from 'dotenv';
import path from 'node:path';
// Tighten the process umask BEFORE any file gets created. 0o077 means files
// land at 0o600 by default and directories at 0o700, so:
//   - cubex.db, cubex.db-wal, cubex.db-shm  (created by SQLite later) → 0o600
//   - server/data/ subdirs (if any get created at runtime) → 0o700
//   - .jwt-secret, .encryption-key (lib/instance-secret.ts) → 0o600
// Without this, sibling files created after the explicit chmod in lib/db.ts
// (like the -wal file that SQLite makes on first write) inherit umask 0o022
// and land world-readable, leaking the contents the explicit chmod was meant
// to protect.
process.umask(0o077);

// Load env from server/.env regardless of where the process was launched from.
// `npm run dev` runs from the project root, so a bare `dotenv/config` would miss this file.
dotenv.config({ path: path.resolve(__dirname, '../.env'), quiet: true });
dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true });

// Passwords are hashed with Node's own argon2 (24.7+). An older Node stops here,
// before any import below opens the database or writes a secret into the data
// folder. lib/password imports only crypto and ./constants.
import { passwordHashingUnavailable } from './lib/password';
const nodeTooOld = passwordHashingUnavailable();
if (nodeTooOld) {
  console.error(`❌ ${nodeTooOld}`);
  process.exit(1);
}

import express from 'express';
import { runMigrations } from './db/migrate';
import { adoptLegacyRunInputs } from './lib/run-inputs/legacy';
import { assertEncryptionConfigured } from './lib/crypto';
import { applyServerMiddleware } from './lib/server-middleware';
import { escapeC1InJson } from './lib/json-c1-escape';
import { answerStall } from './lib/answer-stall';
import { serveClientInProduction } from './lib/serve-client';
import { BUILD_HEADER, currentBuildId } from './lib/build-id';
import { startBackground, installShutdownHandlers } from './lib/server-lifecycle';
import { applyServerTimeouts } from './lib/server-timeouts';
import { receiveBackstopMs, requestDeadline } from './lib/request-deadline';
import { resetOrphanedRuns } from './lib/orphan-runs';
import { redactSecrets } from './lib/http-request';
import { createAccountFromEnv, openSetupWarning } from './services/account';
import { resumeColumnPurges } from './lib/column-purge';
import { resumeRunCleanups } from './lib/run-placeholders';
import { requeueStalledRuns } from './services/stalled-runs';
import { resumeSorts } from './services/sheet-sort';
import { resumeDuplicateRemovals } from './services/dedupe-remove';
import { resumeImports } from './lib/import-undo';
import { resumeTrashRestores } from './services/trash-restore';
import { sealLeftDeletes } from './services/trash-rows-sliced';
import { resumeRunUndos } from './services/run-undo';
import { resumeFieldJobs } from './services/answer-field-fill';
import { workOutOldRuns } from './services/saved-keys-old-runs';
import { resumeDerivedFills } from './services/derived-fill';
import { DERIVED_KINDS } from './services/derived-kinds';
import { resumeRunRewrites } from './services/run-config-rewrite';
import { resumeSheetCopies } from './services/sheet-copy-job';
import { resumeSheetTests } from './services/sheet-test-end';
import authRoutes from './routes/auth';
import tablesRoutes from './routes/tables';
import aiVisibilityRoutes from './routes/ai-visibility';
import hiringRoutes from './routes/hiring';
import openRolesRoutes from './routes/open-roles';
import socialRoutes from './routes/social';
import localBusinessRoutes from './routes/local-businesses';
import tableSheetsRoutes from './routes/tables-sheets';
import sheetsRoutes from './routes/sheets';
import aiRoutes from './routes/ai';
import httpRoutes from './routes/http';
import settingsRoutes from './routes/settings';
import webhooksPublicRoutes from './routes/webhooks-public';
import fileLinkRoutes from './routes/file-links';
import apiV1Routes from './routes/api-v1';
import mcpRoutes from './routes/mcp';
import healthRoutes from './routes/health';
import enrichRoutes from './routes/enrich';
import waterfallRoutes from './routes/waterfall';
import runControlsRoutes from './routes/run-controls';
import runUndoRoutes from './routes/run-undo';
import autorunRoutes from './routes/autorun';
import setupsRoutes from './routes/setups';
import setupRunsRoutes from './routes/setup-runs';
import trashRoutes from './routes/trash';
import { RUN_CLEANUP_STALE_MINUTES, RUN_CLEANUP_SWEEP_MS, RUN_STALL_SWEEP_MS } from './lib/constants';
import { prepareUploadDir } from './lib/uploads';
import { db } from './lib/db';
import { DB_PATH } from './lib/db-path';
import { sizeWalFile } from './lib/wal-file';
import { startWalWatch } from './lib/wal-watch';

// Run database migrations on boot before anything else.
runMigrations();
// Out-of-date stamps from before migration 066 get their input list, before anything reads them.
adoptLegacyRunInputs();
// On Windows the -wal file is made its full size now, before any other thread or process opens the database and
// before the server serves, so no commit has to grow it (lib/wal-file.ts).
sizeWalFile(db, DB_PATH);
// The checkpoint worker copies the WAL back from now on, for this connection and those the threads and processes
// started below open (lib/wal-watch.ts): before any of them starts, and before the jobs resumed below.
startWalWatch();

// Load (or, on first boot, generate) the encryption key now: a malformed
// APP_ENCRYPTION_KEY fails here instead of on the first saved API key, and the
// key file exists before any worker thread could race to create it.
try {
  assertEncryptionConfigured();
} catch (err) {
  console.error(`❌ ${(err as Error).message}`);
  process.exit(1);
}

// Recover runs that were mid-flight when the previous process died (crash /
// SIGKILL / redeploy). resetOrphanedRuns flips them 'pending' + preserves their
// ⏳ placeholders (DB-only — the queue isn't up yet); startBackground re-enqueues
// the returned runs once Sidequest has started, so they RESUME instead of being
// lost. Must run AFTER migrations (worker_generation column) and BEFORE
// startBackground.
const recoveredRuns = resetOrphanedRuns();
// Uploads a restart cut short are useless now (lib/uploads.ts).
prepareUploadDir();

const app = express();
const PORT = Number(process.env.PORT) || 3002;
// Listen address. Unset = every interface, which Docker and Coolify need; the
// one-command installer sets 127.0.0.1 so only the same computer can open Cubex.
const HOST = process.env.HOST || undefined;
const isProduction = process.env.NODE_ENV === 'production';
if (!HOST && !isProduction) {
  console.warn(
    '⚠️  HOST is not set, so Cubex listens on every network interface. ' +
    'Set HOST=127.0.0.1 to keep it on this computer.'
  );
}

// First, so every answer goes through it: JSON and event streams carry
// U+0080-U+009F as escapes (lib/json-c1-escape.ts).
app.use(escapeC1InJson);
// Then the deadline on an answer whose client stopped reading it (lib/answer-stall.ts): it wraps the writes
// above, so it sees each answer's own buffers.
app.use(answerStall);
// Before anything reads a body: the deadline on receiving each request (lib/request-deadline.ts).
app.use(requestDeadline);
applyServerMiddleware(app, { isProduction });

// Cache-Control: private, no-store on every API response.
//   - private: no shared cache (CDNs, corp proxies) should store it
//   - no-store: don't put it in the browser BFCache either — closes the
//     "back button shows stale dashboard after logout" class of bug at the
//     transport layer (we already patched the visible-state half of it in
//     PrivateRoute via the pageshow event)
// SSE streams set their own Cache-Control: no-cache further down the
// chain in lib/sse.ts; that 'no-cache' wins over our 'no-store' because
// it's set later in the response lifecycle. Both are correct for SSE.
const noStore = (_req: express.Request, res: express.Response, next: express.NextFunction) => {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
};
app.use('/api', noStore);
app.use('/mcp', noStore); // MCP tool results carry sheet data too
// The app build served (lib/build-id.ts): an open tab compares it with its own.
app.use('/api', (_req, res, next) => {
  const build = currentBuildId();
  if (build) res.setHeader(BUILD_HEADER, build);
  next();
});

// PUBLIC webhook ingestion — mounted BEFORE the authenticated routes and with NO
// authenticateToken. The token in the path is the capability. The global JSON
// parser is skipped for this prefix (see applyServerMiddleware) so the router's
// own 512KB cap governs. Cache-Control: private, no-store from the /api handler
// above still applies.
app.use('/api/webhooks', webhooksPublicRoutes);
// PUBLIC one-time file links an MCP agent gets for moving a CSV in or out
// (routes/file-links.ts): likewise no auth, the token in the path is the
// capability, and the global parsers skip the prefix so uploads stream to disk.
app.use('/api/files', fileLinkRoutes);

// Programmatic surfaces — personal-access-token auth ONLY (no session cookies).
// The global JSON parsers are skipped for both prefixes (see
// applyServerMiddleware) so Bearer auth runs before any body parse.
app.use('/api/v1', apiV1Routes);
app.use('/mcp', mcpRoutes);

// API routes (authenticated inside each sub-router)
app.use('/api/auth', authRoutes);
app.use('/api/tables/:tableId/sheets', tableSheetsRoutes);
app.use('/api/tables', tablesRoutes);
app.use('/api/sheets', sheetsRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/http', httpRoutes);
app.use('/api/enrich', enrichRoutes);
app.use('/api/waterfall', waterfallRoutes);
app.use('/api/run-controls', runControlsRoutes);
app.use('/api/run-undo', runUndoRoutes);
app.use('/api/autorun', autorunRoutes);
app.use('/api/setups', setupsRoutes);
app.use('/api/ai-visibility', aiVisibilityRoutes);
app.use('/api/hiring', hiringRoutes);
app.use('/api/open-roles', openRolesRoutes);
app.use('/api/social-research', socialRoutes);
app.use('/api/local-businesses', localBusinessRoutes);
app.use('/api/setup-runs', setupRunsRoutes);
app.use('/api/trash', trashRoutes);
app.use('/api/settings', settingsRoutes);

// Liveness/readiness probe (see routes/health.ts).
app.use('/api/health', healthRoutes);

// Serve client static files in production (single-port deployment).
// Cache-header strategy + dotfile denial live in lib/serve-client.ts.
if (isProduction) serveClientInProduction(app);

// An unknown API path answers JSON like every other API error, not Express's
// HTML "Cannot GET" page (the client fallback above skips these prefixes).
app.use(['/api', '/mcp'], (_req, res) => { res.status(404).json({ error: 'Not found' }); });

app.use((err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  // A body cut off (the client went away, or its deadline passed: lib/request-deadline.ts): no one to answer,
  // and nothing worth a stack in the log.
  if (err?.type === 'request.aborted') return;
  // Redact tokens/keys before logging — a bubbled error.message could
  // include the upstream request's Bearer header or sk-... key verbatim
  // (especially from the AI/HTTP runners' fetch failures).
  console.error('Error:', redactSecrets(err.stack || err.message || String(err)));
  // Never leak stack/message to the client, even in dev. The dev branch used to
  // return err.stack + err.message in the response, which (a) leaked internal
  // paths + library versions, and (b) made a Docker image launched without
  // NODE_ENV=production into a live information-disclosure target.
  res.status(500).json({ error: 'Something went wrong!' });
});

function startServer(): void {
  const onListening = () => {
    console.log(`🚀 Cubex server running on http://localhost:${PORT}${HOST ? ` (listening on ${HOST})` : ''}`);
    startBackground(recoveredRuns);
  };
  const server = HOST ? app.listen(PORT, HOST, onListening) : app.listen(PORT, onListening);
  applyServerTimeouts(server, receiveBackstopMs());

  installShutdownHandlers(server);
}

// INITIAL_PASSWORD (optional) creates the account BEFORE the server listens, so
// an install that is public from its first second (Coolify, any hosting panel)
// is never open to first-run setup. See services/account.ts.
createAccountFromEnv().then((result) => {
  // Needed only here: keep it out of the environment the job workers inherit.
  delete process.env.INITIAL_PASSWORD;
  if (result === 'created') console.log('🔐 Account created from INITIAL_PASSWORD');
  if (result === 'exists') console.log(
    'ℹ️  INITIAL_PASSWORD ignored: the account already exists (it only applies on first boot)'
  );
  const open = openSetupWarning(HOST);
  if (open) console.warn(open);
  startServer();
  // Heavy jobs a restart interrupted finish in the background (migrations 003,
  // 004, 010's column fills, 024's clean and 025's formula column fills, 026's
  // duplicate removals, 036's restores from the trash, 041's run undos, 047's
  // sheet copies). Each marks its sheet busy synchronously, before the first request.
  // A row delete cut short keeps what went, its trash batch sealed (services/trash-rows-sliced.ts).
  // A sheet being tested on a copy is read-only again; a test that was ending finishes (migration 070).
  resumeSheetTests();
  resumeSorts();
  resumeDuplicateRemovals();
  resumeImports();
  resumeSheetCopies();
  sealLeftDeletes();
  resumeTrashRestores();
  resumeRunUndos();
  resumeRunRewrites();
  resumeColumnPurges();
  resumeFieldJobs();
  // Runs from before migration 082: which of them used a saved API key (services/saved-keys-old-runs.ts).
  void workOutOldRuns();
  for (const kind of DERIVED_KINDS) resumeDerivedFills(kind);
  resumeRunCleanups();
  setInterval(() => resumeRunCleanups(RUN_CLEANUP_STALE_MINUTES), RUN_CLEANUP_SWEEP_MS).unref();
  // A running run whose worker stopped is queued again (services/stalled-runs.ts).
  setInterval(() => { void requeueStalledRuns(); }, RUN_STALL_SWEEP_MS).unref();
}, (err) => {
  console.error(`❌ ${(err as Error).message}`);
  process.exit(1);
});
