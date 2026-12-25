// What a run's requests got with a saved API key is read only by a caller that may use saved keys (the app, a token
// with 'secrets'). One rule for every door: a run's stored answers (get_run results with include_answers, REST
// ?answers=true), a column made from them (stored_answers add_column), and what a waterfall's HTTP step got back
// that is in no cell (its trace, a dry run's: lib/waterfall/agent-mask.ts). Values a run wrote into cells aren't
// covered: they are cells.
//
// The run keeps that it used one (http_runs.saved_keys_used, migration 082), set when it starts with a request that
// names a saved key, when a row reads one (lib/http-api-key-lookup.ts: a key made after the start), and when a run
// takes over what another got with one: a kept step answer (keysOfKeptAnswer), a sample test's results
// (sheet-test-results.ts). So a renamed or deleted key opens nothing, nor does a resume that turned the run's saved
// keys off. A run marked 0 holds only answers got without one, whatever keys are named like its columns today.
import { db } from '../lib/db';
import { httpRunSecretRefsRequiringScope, savedKeyRefsInRun } from '../lib/http-secrets-scan';

// saved_keys_used for a run about to start. allowSecrets: its saved-key policy (http_runs.allow_secrets).
export function savedKeysAtStart(userId: string, config: unknown, allowSecrets: boolean | number): 0 | 1 {
  return allowSecrets && savedKeyRefsInRun(userId, config).length > 0 ? 1 : 0;
}

// A waterfall row replays what an HTTP step got in an earlier run (its own auto-run's, or the run a retry follows):
// unless that run used no saved key, this one counts as a run that did. Call before the row is written.
export function keysOfKeptAnswer(runId: string, userId: string, from: string): void {
  if (from === runId) return;
  db.prepare(`UPDATE http_runs SET saved_keys_used = 1 WHERE id = ? AND user_id = ? AND saved_keys_used IS NOT 1
    AND NOT EXISTS (SELECT 1 FROM http_runs f WHERE f.id = ? AND f.user_id = ? AND f.saved_keys_used = 0)`)
    .run(runId, userId, from, userId);
}

interface KeyedRun { config: string | null; allow_secrets: number; saved_keys_used: number | null }

// Why a caller without the scope can't read what the run's requests got, or null. whose: the run or column it asked
// about; what: what it asked for.
function refusal(userId: string, run: KeyedRun, whose: string, what: string): string | null {
  const names = httpRunSecretRefsRequiringScope(userId, run, false);
  if (run.saved_keys_used === 0 && names.length === 0) return null;
  if (run.saved_keys_used === null && names.length === 0) {
    return `Cubex is still checking whether ${whose} requests, made before an update, used a saved API key. Try again `
      + `in a few minutes: until then, ${what} needs the 'secrets' scope.`;
  }
  const keys = names.length ? `saved API key(s) (${names.join(', ')})` : 'a saved API key';
  // Marked 0: none got its answers, but its next runs would read the ones it names now.
  const use = run.saved_keys_used === 0 ? 'name' : 'used';
  return `${whose[0].toUpperCase()}${whose.slice(1)} requests ${use} ${keys}: ${what} needs the 'secrets' scope.`;
}

// A run marks its key before it stores an answer got with it, so read the answers first and ask this after: a run
// still going can't slip one in between.
export function answersNeedSecrets(
  runId: string, userId: string, hasSecretsScope: boolean,
): string | null {
  if (hasSecretsScope) return null;
  const run = db.prepare('SELECT config, allow_secrets, saved_keys_used FROM http_runs WHERE id = ? AND user_id = ?')
    .get(runId, userId) as KeyedRun | undefined;
  return run && run.saved_keys_used !== 0 ? refusal(userId, run, "this run's", 'reading its stored answers') : null;
}

// The same for a column made from its runs' answers: it reads every run of the column, and the newest one's request
// fills it from then on, so that one's request is read for the names of today's keys too.
export function columnAnswersNeedSecrets(
  sheetId: string, userId: string, statusColumn: string, hasSecretsScope: boolean,
): string | null {
  if (hasSecretsScope) return null;
  // The index's own condition is spelled out: SQLite uses a partial index only then.
  const keyed = db.prepare(`SELECT config, allow_secrets, saved_keys_used FROM http_runs
    WHERE sheet_id = ? AND master_column_name = ? AND saved_keys_used IS NOT 0 AND +user_id = ?
    ORDER BY saved_keys_used DESC LIMIT 1`).get(sheetId, statusColumn, userId) as KeyedRun | undefined;
  const newest = db.prepare(`SELECT config, allow_secrets, saved_keys_used FROM http_runs
    WHERE sheet_id = ? AND user_id = ? AND master_column_name = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`)
    .get(sheetId, userId, statusColumn) as KeyedRun | undefined;
  for (const run of [keyed, newest]) {
    const why = run && refusal(userId, run, `"${statusColumn}"'s`, 'making a column from its stored answers');
    if (why) return why;
  }
  return null;
}
