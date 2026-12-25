// Whether each run from before http_runs.saved_keys_used (migration 082) used a saved API key, worked out once in
// the background after boot. Such a run counts as one that did until its turn (services/run-saved-keys.ts), so
// nothing opens meanwhile, and a pass cut short goes on at the next boot. It reads what the run left:
//   an enrichment never reads saved keys;
//   a waterfall was allowed them only when a step named one at its start (allow_secrets 1), or has a name in a
//     step's request that isn't one of its inputs (a key it had before a resume turned them off);
//   an HTTP API run keeps each row's request with a key it read shown as [REDACTED:<name>], under the name it had
//     then: its rows are walked until one shows it.
// A run marked since by its own rows is left as it is. A run whose sheet's rows are moving is asked again after the
// others, so one busy sheet never holds up the rest.
import { db } from '../lib/db';
import { HEAVY_JOB_RETRY_MS } from '../lib/constants';
import { asBulkWriter } from '../lib/bulk-slices';
import { isEnrichmentConfig } from '../lib/enrich-run-config';
import { extractTemplateTokenNames, type HTTPRequestConfig } from '../lib/http-request-template';
import { httpConfigHasKeyShapedToken } from '../lib/http-secrets-scan';
import { templateTokenIs } from '../lib/template-token-match';
import { isWaterfallConfig, stepRequestConfig } from '../lib/waterfall/config';
import { walkRunResults } from './run-results-walk';

// How many runs one slice looks at, and how often the runs of busy sheets are asked again.
const RUNS_A_SLICE = 100;
const BUSY_TRIES = 200;
const USED = Symbol('used');

interface OldRun { id: string; user_id: string; sheet_id: string; config: string | null; allow_secrets: number }

const textsOf = (r: HTTPRequestConfig): string[] =>
  [r.url, ...Object.entries(r.headers ?? {}).flat(), r.body].filter((t): t is string => typeof t === 'string');

// 0 or 1 from the run's setup alone; null: its rows have to be read.
export function keysFromSetup(run: Pick<OldRun, 'config' | 'allow_secrets'>): 0 | 1 | null {
  let config: unknown = null;
  try { config = JSON.parse(run.config ?? 'null'); } catch { return null; }
  if (isEnrichmentConfig(config)) return 0;
  if (isWaterfallConfig(config)) {
    if (run.allow_secrets !== 0) return 1;
    // Its steps' requests only: the config's own request holds the inputs' columns.
    const inputs = config.waterfall.inputs.map(i => i.key);
    return config.waterfall.steps.flatMap(s => (s.choices.kind === 'http' ? textsOf(stepRequestConfig(s.choices)) : []))
      .flatMap(extractTemplateTokenNames).some(name => !inputs.some(key => templateTokenIs(name, key))) ? 1 : 0;
  }
  return httpConfigHasKeyShapedToken(run.config) ? null : 0;
}

// Whether a row's kept request shows a saved key; 'busy' while its sheet's rows move.
async function keysFromRows(run: OldRun): Promise<0 | 1 | 'busy'> {
  const shows = db.prepare(`SELECT 1 FROM http_results WHERE rowid IN (SELECT value FROM json_each(?))
    AND +user_id = ? AND instr(request_config, '[REDACTED:') > 0 LIMIT 1`);
  try {
    const end = await walkRunResults({
      runId: run.id, sheetId: run.sheet_id, userId: run.user_id, from: { cursor: -1, generation: null }, sheet: 'still',
      step: slice => { if (shows.get(JSON.stringify(slice.rowids), run.user_id)) throw USED; },
    });
    return end === 'busy' ? 'busy' : 0;
  } catch (error) {
    if (error === USED) return 1;
    throw error;
  }
}

let going: Promise<void> | null = null;

export function workOutOldRuns(): Promise<void> {
  going ??= pass().catch(error => {
    // Those left still count as runs that used a key; the next boot goes on.
    console.error('Working out which older runs used saved API keys stopped:', (error as Error).message);
  }).finally(() => { going = null; });
  return going;
}

async function pass(): Promise<void> {
  const ids = db.prepare(`SELECT id FROM http_runs WHERE saved_keys_used IS NOT 0 AND saved_keys_used IS NULL`)
    .pluck().all() as string[];
  if (ids.length === 0) return;
  const read = db.prepare('SELECT id, user_id, sheet_id, config, allow_secrets FROM http_runs WHERE id = ?');
  const save = db.prepare('UPDATE http_runs SET saved_keys_used = ? WHERE id = ? AND user_id = ? '
    + 'AND saved_keys_used IS NULL');
  const byRows: string[] = [];
  await asBulkWriter(async w => {
    for (let i = 0; i < ids.length; i += RUNS_A_SLICE) {
      await w.slice(() => {
        for (const id of ids.slice(i, i + RUNS_A_SLICE)) {
          const run = read.get(id) as OldRun | undefined;
          if (!run) continue;
          const used = keysFromSetup(run);
          if (used === null) byRows.push(id);
          else save.run(used, id, run.user_id);
        }
      });
    }
  });
  let left = byRows;
  for (let tries = 0; left.length > 0 && tries < BUSY_TRIES; tries++) {
    if (tries > 0) await new Promise(r => { setTimeout(r, HEAVY_JOB_RETRY_MS).unref(); });
    const busy: string[] = [];
    for (const id of left) {
      const run = read.get(id) as OldRun | undefined;
      if (!run) continue;
      const used = await keysFromRows(run);
      if (used === 'busy') busy.push(id);
      else save.run(used, id, run.user_id);
    }
    left = busy;
  }
}
