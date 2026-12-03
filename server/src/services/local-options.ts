// What the app's Find local businesses dialog offers (a read of treg's catalog,
// cached as every catalog read is): what one Maps search costs at most, and
// what each step costs a business at most (null: it can't be set up now, or has
// no known price). Each price is the most its run lets a row cost (the cap it
// sends treg), worked out by the same builder the table's runs use. cityLeadUsd: what a city search holds for each
// business with an email it may buy (null: it can't be set up now), from its run built for one.
import { NEEDS_CONTACTS, STEPS, type LocalStep } from '../lib/local/names';
import { businessColumnsOf } from '../lib/local/spec';
import { buildLocalRuns, type LocalRuns } from './local-steps';
import type { BuiltRun } from './social-steps';
import type { RunFail } from './run-shared';

export interface LocalOptions {
  searchUsd: number | null; cityLeadUsd: number | null; steps: Record<LocalStep, number | null>;
}

const capOf = (run: BuiltRun | null | undefined): number | null => run?.config.enrichment.maxCostPerRowUsd ?? null;

// A table made with only this step (and Contacts, for a step that reads its links): its runs.
const builtWith = (step: LocalStep | null): Promise<{ ok: LocalRuns } | RunFail> => {
  const steps: LocalStep[] = !step ? [] : NEEDS_CONTACTS.includes(step) ? ['contacts', step] : [step];
  return buildLocalRuns({ steps, mode: 'areas', country: 'US', mostPerCity: null }, businessColumnsOf(steps));
};
const cityWithOne = () => buildLocalRuns({ steps: [], mode: 'cities', country: 'US', mostPerCity: 1 },
  businessColumnsOf([], 'cities'));

// Fails when the Maps search itself can't be set up (treg's catalog unreachable, the tool gone).
export async function localOptions(): Promise<{ ok: LocalOptions } | RunFail> {
  const [alone, city, ...each] = await Promise.all([builtWith(null), cityWithOne(), ...STEPS.map(builtWith)]);
  if ('fail' in alone) return alone;
  const steps = Object.fromEntries(STEPS.map((s, i) => {
    const runs = each[i];
    if ('fail' in runs) return [s, null];
    return [s, capOf(s === 'reviews' ? runs.ok.reviews : runs.ok.steps[s])];
  })) as Record<LocalStep, number | null>;
  const cityLeadUsd = 'fail' in city ? null : capOf(city.ok.search);
  return { ok: { searchUsd: capOf(alone.ok.search), cityLeadUsd, steps } };
}
