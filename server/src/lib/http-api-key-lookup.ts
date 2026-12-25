import { db } from './db';
import { decrypt } from './crypto';

interface SavedKeyRow { key_value_encrypted: string; used?: number | null }

// Resolve a saved API key value by name for the HTTP-enrichment template path.
//
// runId (optional): when set, the key row is fetched ONLY if that run's
// allow_secrets policy still permits it — as ONE atomic SQL statement joining
// api_keys to http_runs. This is what closes the resume-freeze TOCTOU: the
// worker runs in its own thread while a no-'secrets' resume commits
// `allow_secrets = 0` from the API thread, so a JS-level "capture the boolean
// then look up the key" has a gap between the two SELECTs where the freeze can
// land. Folding the policy into the SAME query the key comes from removes that
// gap — SQLite evaluates the statement atomically, so the key is returned iff
// the policy is permissive AT THE MOMENT OF THE LOOKUP. runId omitted (preview,
// AI-config assist) ⇒ plain lookup, policy enforced by the caller's boolean.
//
// A run that reads a key keeps that it did (http_runs.saved_keys_used), written before the key is handed out: its
// answers then stay behind the 'secrets' scope whatever happens to the key (services/run-saved-keys.ts).
export function lookupApiKey(userId: string, name: string, runId?: string): string | null {
  const row = runId
    ? db.prepare(
        `SELECT k.key_value_encrypted, r.saved_keys_used AS used FROM api_keys k
         JOIN http_runs r ON r.id = ? AND r.allow_secrets != 0
         WHERE k.user_id = ? AND k.name = ?`,
      ).get(runId, userId, name) as SavedKeyRow | undefined
    : db.prepare(
        'SELECT key_value_encrypted FROM api_keys WHERE user_id = ? AND name = ?',
      ).get(userId, name) as SavedKeyRow | undefined;
  if (!row) return null;
  const decrypted = decrypt(row.key_value_encrypted);
  if (decrypted === null) {
    console.error(`API key "${name}" decrypt failed for user ${userId}; treating as missing.`);
  } else if (runId && row.used !== 1) {
    db.prepare('UPDATE http_runs SET saved_keys_used = 1 WHERE id = ? AND user_id = ?').run(runId, userId);
  }
  return decrypted;
}
