// Using a setup on a sheet: fitted to the sheet (inputs matched, steps
// renamed, lib/setups/apply-plan.ts), where a step whose column the sheet has
// already, made the same way, carries it on (fills only the rows it hasn't
// done) instead of being refused; checked against what the account has (the
// saved keys it names, a column of the same name that would be read in a
// key's place, the AI models, setup-apply-checks.ts), then either priced
// (estimateOnly: a pure read) or started: a setup_runs record, whose first
// layer starts at once and the rest as the ones before finish
// (setup-runner.ts). A token without 'secrets' can't use a setup whose
// requests read a saved key. firstRows tests it on the top rows of the sheet
// (auto-run isn't turned on after a test). With a ceiling (maxCostUsd), it is
// kept in the record's plan for its steps' limits (setup-ceiling.ts): the setup
// starts even when its estimate could pass it, and pauses where it runs out. A
// ceiling that can't hold one row of what runs first, or a step with no price
// (unless allowUnpriced), is refused ('over_ceiling') and creates nothing. The
// check for another live setup making the same columns is made again right
// before the record is written, so two uses at once start one.
// fitSetup is the half before the price, shared with a setup call's estimate
// on its items, which has no sheet (setup-call-estimate.ts).
import { db } from '../lib/db';
import { MAX_SETUP_TEST_ROWS } from '../lib/constants-setups';
import { getSheetColumns, verifySheetOwnership } from '../lib/sql-helpers';
import { sheetBusyWith, busyMessage } from '../lib/sheet-busy';
import { planApply, type ApplyChoices } from '../lib/setups/apply-plan';
import { mainColumn, type SetupSpec } from '../lib/setups/spec';
import type { SheetColumnStep, StepMode } from '../lib/setups/again';
import { getSetup, type SetupDetail } from './setup-library';
import { savedKeyNames } from './saved-keys';
import { sheetCandidates } from './setup-steps';
import { estimateSetup, type SetupEstimate } from './setup-estimate';
import { insertSetupRun, getSetupRun, type SetupRunView } from './setup-run-store';
import { advanceSetupRun } from './setup-runner';
import {
  enrichmentProvidersProblem, keyProblem, liveSetupClash, withModels, type ApplyFail,
} from './setup-apply-checks';
import { webhookIdProblem } from './run-hooks-attach';
import { countOf, logSheetChange } from '../lib/change-log';
import { actorSpendRefusal } from './token-spend';
import { ceilingProblem, ceilingView } from '../lib/cost-ceiling';
import { setupCeilingFigures, setupCeilingOf } from './setup-ceiling';

export type { ApplyFail } from './setup-apply-checks';

export interface ApplyInput extends ApplyChoices {
  models?: Record<string, string>; // an AI step's main column → the model it runs on
  firstRows?: number | null;       // test on the top rows; null/undefined: every row
  estimateOnly: boolean;
  webhookId?: string | null;       // a run webhook told when the setup finishes (REST/MCP)
  // The cost ceiling (lib/cost-ceiling.ts): checked against the estimate here,
  // then each AI and enrichment step's limit as it starts (setup-ceiling.ts).
  maxCostUsd?: number | null;
  allowUnpriced?: boolean;
  // A setup call on a hidden working table (setup-call.ts): auto-run is never turned on there.
  call?: boolean;
}
// makes: every column its steps make or carry on; carries_on: the main columns
// of the steps that carry a column of the sheet on.
export type PricedEstimate = SetupEstimate & ReturnType<typeof ceilingView>;
export type ApplyOutcome =
  | { ok: { estimate: PricedEstimate; inputs: Record<string, string>; makes: string[]; carries_on: string[] } }
  | { ok: { setup_run: SetupRunView } }
  | ApplyFail;

const bad = (message: string): ApplyFail => ({ fail: 'bad_request', message });

// Where a setup is fitted: a sheet (its columns and the columns it has filled), or a setup call's items, without a
// sheet (sheetId null; columns: the setup's inputs; nothing filled yet).
export interface FitAt { sheetId: string | null; columns: string[]; existing: SheetColumnStep[] }
export interface Fitted {
  spec: SetupSpec; layers: number[]; modes: StepMode[]; makes: string[]; inputs: Record<string, string>;
}

// The setup fitted to where it's used and checked against what the account has: all an estimate and a start
// check before the price.
export async function fitSetup(
  userId: string, setup: SetupDetail, at: FitAt, input: ApplyInput, caller: { hasSecretsScope: boolean },
): Promise<{ ok: Fitted } | ApplyFail> {
  if (setup.spec.steps.length === 0) return bad('This setup is damaged: it has no steps. Save it again.');
  const hookProblem = webhookIdProblem(userId, input.webhookId);
  if (hookProblem) return bad(hookProblem);
  const plan = planApply(setup.spec, at.columns, input, at.existing, new Set(savedKeyNames(userId)));
  if ('problem' in plan) {
    return { fail: plan.taken ? 'conflict' : 'bad_request', message: plan.problem, missing: plan.missing,
      taken: plan.taken };
  }
  const { modes, layers, makes } = plan.ok;
  // Models are picked by the setup's own column names, before any rename.
  const spec = await withModels(plan.ok.spec, setup.spec, input.models ?? {}, modes, at.existing, at.sheetId, userId);
  if ('fail' in spec) return spec;
  const providerProblem = await enrichmentProvidersProblem(spec, modes);
  if (providerProblem) return providerProblem;
  const problem = keyProblem(userId, spec, at.columns, caller.hasSecretsScope)
    ?? (at.sheetId === null ? null : liveSetupClash(userId, at.sheetId, makes));
  if (problem) return problem;
  return { ok: { spec, layers, modes, makes, inputs: plan.ok.inputs } };
}

export async function applySetup(
  userId: string, sheetId: string, setupId: string, input: ApplyInput, caller: { hasSecretsScope: boolean },
): Promise<ApplyOutcome> {
  const setup = getSetup(userId, setupId);
  if (!setup) return { fail: 'not_found', message: 'Setup not found' };
  if (!verifySheetOwnership(sheetId, userId)) return { fail: 'not_found', message: 'Sheet not found' };
  const first = input.firstRows ?? null;
  if (first !== null && !(Number.isSafeInteger(first) && first >= 1 && first <= MAX_SETUP_TEST_ROWS)) {
    return bad(`firstRows must be a whole number from 1 to ${MAX_SETUP_TEST_ROWS}.`);
  }
  const columns = getSheetColumns(sheetId, userId, false);
  const existing = sheetCandidates(sheetId, userId);
  const fitted = await fitSetup(userId, setup, { sheetId, columns, existing }, input, caller);
  if ('fail' in fitted) return fitted;
  const { spec, layers, modes, makes } = fitted.ok;

  const rowIds = first === null ? null : db.prepare(`SELECT id FROM rows WHERE sheet_id = ? AND user_id = ?
    ORDER BY row_index LIMIT ?`).pluck().all(sheetId, userId, first) as string[];
  const rows = rowIds ? rowIds.length
    : db.prepare('SELECT COUNT(*) FROM rows WHERE sheet_id = ? AND user_id = ?').pluck().get(sheetId, userId) as number;
  if (rows === 0) return bad('This sheet has no rows yet. Import or add rows first, then use the setup.');
  const layered = { spec, layers, modes };
  const ceiling = { maxCostUsd: input.maxCostUsd ?? null, allowUnpriced: !!input.allowUnpriced };

  // Priced for an estimate, and for a start under a ceiling (the same figures).
  let priced: PricedEstimate | null = null;
  if (input.estimateOnly || ceiling.maxCostUsd !== null) {
    const indexes = rowIds ? db.prepare(`SELECT row_index FROM rows WHERE sheet_id = ? AND user_id = ?
      ORDER BY row_index LIMIT ?`).pluck().all(sheetId, userId, first) as number[] : null;
    const est = await estimateSetup(userId, { sheetId }, layered, columns, rows, indexes, existing);
    priced = { ...est, ...ceilingView(setupCeilingFigures(est), ceiling) };
  }
  if (input.estimateOnly) {
    const carries = spec.steps.filter((_, i) => modes[i] === 'again').map(mainColumn);
    return { ok: { estimate: priced!, inputs: fitted.ok.inputs, makes, carries_on: carries } };
  }
  const over = priced && ceilingProblem(setupCeilingFigures(priced), ceiling);
  if (over) return { fail: 'over_ceiling', message: over, estimate: priced! };
  // Its steps spend for the access token applying it (setup-runner.ts).
  const capped = actorSpendRefusal(userId);
  if (capped) return { fail: 'forbidden', message: capped };
  const busy = sheetBusyWith(sheetId);
  if (busy) return { fail: 'conflict', message: busyMessage(busy) };
  // Asked again, with no wait before the record is written: another use of a setup making these columns may have
  // written its record while this one picked its models or priced it (as column runs do, column-run.ts).
  const clash = liveSetupClash(userId, sheetId, makes);
  if (clash) return clash;
  const choices = { inputs: fitted.ok.inputs, names: input.names ?? {}, models: input.models ?? {} };
  const kept = priced && ceiling.maxCostUsd !== null ? { ceiling: setupCeilingOf(priced, ceiling) } : {};
  const id = insertSetupRun({
    userId, sheetId, setupId: setup.id, setupName: setup.name, plan: { ...layered, choices, ...kept },
    targetRowIds: rowIds,
    allowSecrets: caller.hasSecretsScope, autoRun: rowIds === null && !input.call, webhookId: input.webhookId ?? null,
  });
  logSheetChange(sheetId, userId, 'setup_used',
    `Used the setup "${setup.name}"${rowIds ? ` on the first ${countOf(rowIds.length, 'row')}` : ''}`,
    { detail: { setup_id: setup.id, setup_run_id: id, makes } });
  // The first layer starts now; the sweep carries on if this round can't (it's logged, not the caller's error).
  try {
    await advanceSetupRun(id);
  } catch (err) {
    console.error(`Setup run ${id} couldn't start its first steps yet:`, err);
  }
  return { ok: { setup_run: getSetupRun(userId, id)! } };
}
