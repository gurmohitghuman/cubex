// Using a setup on a sheet, a layer at a time (API process). A step starts
// once every step whose columns it reads has finished: AI columns have no
// auto-run, so nothing else would run them after the columns they read are
// filled. advanceSetupRun starts the current layer's steps, checks the ones
// running, and moves to the next layer when all are done; the sweep
// (setup-sweep.ts) calls it for each live record, so a restart picks a chain
// up from the table alone. A step in 'again' mode carries a column the sheet
// has on (setup-step-again.ts): no row left to do is done, a run working on
// it is waited for. A step whose start is refused because another run holds a
// column it reads (going, or stopped and putting its ⏳ cells back) waits too,
// its note naming the column, and starts once it's free (a pause or stop of
// the setup meanwhile starts nothing). A run that fails or is cancelled ends the chain, and one that pauses itself
// pauses it (its words); rows that failed inside a run don't (they read as empty further on). The last layer done,
// the setup's auto-runs are turned on (not after a test).
// A column run (column-run.ts) goes the same way, each step one of the sheet's
// run columns started through its own rerun (column-run-step.ts).
import { db } from '../lib/db';
import { isBusyMessage, sheetHeld } from '../lib/sheet-busy';
import { isUpdatingMessage } from '../lib/self-update-lock';
import { heldWaitWords } from '../lib/run-held-words';
import { startSetupStep } from './setup-step-start';
import { startColumnStep } from './column-run-step';
import { startAgainStep } from './setup-step-again';
import { saveAutorunSettings } from './autorun-settings';
import { entryFor } from './autorun-entry';
import { cancelRun, pauseRun } from './run-lifecycle';
import { adopt, holdPaused, pausedWhy, progress, rowIndexes, runError } from './setup-step-state';
import {
  loadSetupRun, modesOf, planOf, saveSteps, setStatus, stepCount, stepMain, stepsOf, type SetupRunRow, type StepRecord,
} from './setup-run-store';
import { withoutChangeLog } from '../lib/change-log';
import { currentActor, runAs } from '../lib/actor';
import { stepGate } from './setup-ceiling';

async function finish(r: SetupRunRow, steps: StepRecord[]): Promise<void> {
  const plan = planOf(r), modes = modesOf(plan);
  if (r.auto_run) {
    for (const [i, s] of plan.spec.steps.entries()) {
      if ((s.kind !== 'http' && s.kind !== 'enrichment') || !s.autoRun) continue;
      // A column carried on keeps an auto-run it has on already, with its own rule and caps.
      if (modes[i] === 'again' && entryFor(r.sheet_id, r.user_id, s.name)?.enabled) continue;
      const out = await saveAutorunSettings(r.user_id, r.sheet_id, {
        column: s.name, enabled: true, where: null, runIf: s.autoRun.runIf,
        dailyCapUsd: s.autoRun.dailyCapUsd, dailyRowCap: s.autoRun.dailyRowCap,
      }, { hasSecretsScope: !!r.allow_secrets });
      if ('fail' in out) steps[i].note = `Auto-run wasn't turned on: ${out.message}`;
    }
  }
  saveSteps(r.id, steps);
  setStatus(r.id, 'done');
}

const waitingAgain = (refill: boolean): StepRecord =>
  (refill ? { state: 'waiting', refill: true } : { state: 'waiting' });

// Starts step i (marked 'starting' first, so a restart adopts what it made).
// 'waiting': not this round; 'running' or 'done': it moved on; 'ended': the
// setup failed, or was paused or stopped meanwhile, or paused at its token's
// spend cap or its ceiling (setup-ceiling.ts: the step still waiting, its
// running runs paused; resumed once the cap is raised, it goes on). A step
// that spends (AI, enrichment) spends for the setup's token, which
// advanceSetupRun runs it as, and starts with what is left of the ceiling.
async function startStep(
  r: SetupRunRow, i: number, steps: StepRecord[],
): Promise<'waiting' | 'running' | 'done' | 'ended'> {
  const plan = planOf(r), main = stepMain(plan, i);
  const gate = stepGate(r, i, steps);
  if ('refused' in gate) {
    saveSteps(r.id, steps);
    if (setStatus(r.id, 'paused', `"${main}" didn't start: ${gate.refused}`)) holdPaused(loadSetupRun(r.id)!);
    return 'ended';
  }
  if ('wait' in gate) {
    steps[i] = { ...waitingAgain(!!steps[i].refill), note: 'It has no known price, so it starts once the '
      + 'steps beside it are done, on what they leave of the ceiling.' };
    saveSteps(r.id, steps);
    return 'waiting';
  }
  const refill = !!steps[i].refill;
  steps[i] = refill ? { state: 'starting', refill: true } : { state: 'starting' };
  saveSteps(r.id, steps);
  const out = await startOne(r, plan, i, gate.limitUsd, refill);
  if ('wait' in out || ('fail' in out && startWaits(out))) {
    // A column it reads that another run holds (RunFail.held): it waits for that column, saying so.
    const held = 'fail' in out ? out.held : undefined;
    steps[i] = held ? { ...waitingAgain(refill), note: heldWaitWords(held.column, held.hold) } : waitingAgain(refill);
    saveSteps(r.id, steps);
    return 'waiting';
  }
  if ('done' in out) {
    steps[i] = { state: 'done', note: out.done };
    saveSteps(r.id, steps);
    return 'done';
  }
  if ('follow' in out) {
    steps[i] = { state: 'running', kind: out.follow.kind, recordId: out.follow.recordId, follow: true };
    saveSteps(r.id, steps);
    return 'running';
  }
  if ('fail' in out) {
    steps[i] = { state: 'failed', note: out.message };
    saveSteps(r.id, steps);
    setStatus(r.id, 'failed', `"${main}" couldn't start: ${out.message}`);
    return 'ended';
  }
  steps[i] = { state: 'running', ...out.ok };
  saveSteps(r.id, steps);
  // Paused or stopped while the start awaited: the run it started follows.
  const status = loadSetupRun(r.id)?.status;
  if (status === 'running') return 'running';
  if (out.ok.kind === 'ai' || out.ok.kind === 'http') {
    if (status === 'paused') pauseRun(out.ok.kind, out.ok.runId, r.user_id);
    else await cancelRun(out.ok.kind, out.ok.runId, r.user_id);
  }
  return 'ended';
}

// Step i's start: a column run's column, a setup's column carried on, or a setup's new column.
function startOne(r: SetupRunRow, plan: ReturnType<typeof planOf>, i: number, limitUsd: number | null,
  refill: boolean) {
  if (plan.columns) {
    return startColumnStep(r, plan.columns.steps[i], plan.columns,
      { allowSecrets: !!r.allow_secrets, limitUsd });
  }
  const step = plan.spec.steps[i];
  const opts = { rowIndexes: rowIndexes(r), allowSecrets: !!r.allow_secrets, spendLimitUsd: limitUsd };
  return modesOf(plan)[i] === 'again'
    ? startAgainStep(r.user_id, r.sheet_id, step, { ...opts, autoRun: !!r.auto_run, refill })
    : startSetupStep(r.user_id, r.sheet_id, step, opts);
}

// Pure: a step's start refused for now, not failed: the sheet busy, a column another run holds (RunFail.held), or
// an update from Settings underway (lib/self-update-lock.ts). The step waits and is tried again next sweep.
export function startWaits(out: { message: string; held?: unknown }): boolean {
  return isBusyMessage(out.message) || isUpdatingMessage(out.message) || !!out.held;
}

const running = new Set<string>();

export async function advanceSetupRun(id: string): Promise<void> {
  if (running.has(id)) return;
  running.add(id);
  try {
    // Its steps (columns, runs, auto-run) log nothing of their own: the
    // sheet's change log has "Used the setup" (setup-apply.ts). They spend for
    // the token that applied it, also when the sweep goes on with it.
    const tokenId = db.prepare('SELECT access_token_id FROM setup_runs WHERE id = ?').pluck().get(id) as
      string | null | undefined;
    await runAs({ ...currentActor(), tokenId: tokenId ?? null }, () => withoutChangeLog(() => advance(id)));
  } finally {
    running.delete(id);
  }
}

async function advance(id: string): Promise<void> {
  for (;;) {
    const r = loadSetupRun(id);
    if (!r || r.status !== 'running') return;
    const plan = planOf(r), { spec, layers } = plan, modes = modesOf(plan);
    const steps = stepsOf(r);
    const now = Array.from({ length: stepCount(plan) }, (_, i) => i).filter(i => layers[i] === r.layer);
    if (now.length === 0) return finish(r, steps);
    let waiting = false;
    for (const i of now) {
      const st = steps[i], main = stepMain(plan, i);
      const kind = plan.columns ? (plan.columns.steps[i].kind === 'ai' ? 'ai' : 'http') : spec.steps[i].kind;
      // A setup's run carrying a column on is started again rather than adopted: its column's auto-run makes
      // runs of its own, and a second start is safe (it waits for a run working there, takes only rows not
      // done). A column run's step is adopted: started again, an "all" or out-of-date one would pay twice.
      const rerun = !plan.columns && modes[i] === 'again' && kind !== 'clean' && kind !== 'formula';
      if (st.state === 'starting') steps[i] = (rerun ? null : adopt(r, main, kind)) ?? waitingAgain(!!st.refill);
      if (steps[i].state === 'waiting') {
        // A fill, sort, import or export holds the sheet: try again next sweep.
        if (sheetHeld(r.sheet_id)) { waiting = true; continue; }
        // Paused or stopped meanwhile (an earlier start in this layer awaited): start nothing more.
        if (loadSetupRun(id)?.status !== 'running') { saveSteps(id, steps); return; }
        const moved = await startStep(r, i, steps);
        if (moved === 'ended') return;
        if (moved !== 'done') waiting = true;
        continue;
      }
      if (steps[i].state !== 'running') continue;
      const p = progress(r, steps[i], main);
      if (p === 'working') { waiting = true; continue; }
      if (p === 'paused') {
        // Its run paused itself (its share of the ceiling, a limit, a cap): the setup pauses, the layer's runs too.
        saveSteps(id, steps);
        if (setStatus(id, 'paused', pausedWhy(r, i, steps[i]))) holdPaused(loadSetupRun(id)!);
        return;
      }
      if (p === 'done') { steps[i] = { ...steps[i], state: 'done' }; continue; }
      // A column carried on that stopped following its columns meanwhile is filled again.
      if (p === 'stopped') { steps[i] = waitingAgain(true); waiting = true; continue; }
      const why = p === 'gone' ? 'its column was deleted' : p === 'cancelled' ? 'it was stopped'
        : runError(steps[i]) ?? 'it failed';
      steps[i] = { ...steps[i], state: p === 'cancelled' ? 'cancelled' : 'failed', note: why };
      saveSteps(id, steps);
      setStatus(id, p === 'cancelled' ? 'cancelled' : 'failed', `"${main}" didn't finish: ${why}.`);
      return;
    }
    saveSteps(id, steps);
    if (waiting) return;
    db.prepare(`UPDATE setup_runs SET layer = layer + 1, updated_at = datetime('now')
      WHERE id = ? AND status = 'running' AND layer = ?`).run(id, r.layer);
  }
}
