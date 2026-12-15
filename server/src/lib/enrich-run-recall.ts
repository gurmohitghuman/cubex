// What a column's enrichment was set up with, read back from its newest run's
// config (pure): the drawer's "Edit enrichment" starts from it, and the column
// menu's reruns ("Retry failed rows"…) run it again on other rows. Each choice
// comes from the stored config only; the start re-checks it against treg's
// live catalog (services/enrich-run-build.ts), so a retired tool or a dropped
// output is refused there, as for a new run.
import { CUBEX_PATHS, inputTemplates, type EnrichCondition, type EnrichRunConfig } from './enrich-run-config';
import type { EmailStrategy } from './enrich-email-status';
import type { EnrichRunInput, InputBinding, OutputInput } from './enrich-run-input';
import type { ListInput } from './enrich-list-input';
import { ruleFromConditions } from './run-condition';
import type { EstimateList } from './enrich-estimate-input';

export interface RecalledChoices {
  toolId: string;
  toolName: string;
  preset: 'verified_email' | null;
  columnName: string;
  inputs: Record<string, InputBinding>;
  cleanDomains: boolean;
  providerOrder: string[];
  // Providers a run from before lists left out (switched off, or unable to run in a sheet). A run with a list
  // has none: its lists already leave its skips out, and a finder left out of its list may still check.
  skipProviders: string[];
  // The run's provider list and its checks' (lib/enrich-provider-list.ts); null for a run from before lists,
  // which asked every provider it didn't leave out (the next run asks the same, and keeps that list).
  providers: string[] | null;
  checkProviders: string[] | null;
  stopAtFirst: boolean;
  email: { accept: EmailStrategy; guess: boolean; pattern: string } | null;
  outputs: OutputInput[];
  conditions: EnrichCondition[];
  // "Only run if" as one rule: the run's own, or its older condition list
  // written as one (then `conditions` is empty, so they aren't applied twice).
  runIf: string | null;
  maxCostPerRowUsd: number | null;
  // Rows at once the run was started with (null: the default).
  concurrency: number | null;
  // Retries per row on provider 429s (null/absent: the default).
  rateLimitRetries?: number | null;
  // A tool that answers later: what its results tool's optional inputs were sent as.
  resultsInputs?: Record<string, string>;
  fresh: boolean;
  // A list job: where its results go and the fields it keeps.
  list: ListInput | null;
}

const COLUMN_REF = /^\{\{(.+)\}\}$/;
// The drawer's own paths for Cubex's outputs (client enrich-modal/outputs.ts).
const CLIENT_PATHS: Record<string, string | null> = {
  email: '$.output.email', email_status: null, found_by: '$._treg.served_by', checked_by: null,
};

function recallOutput(m: { columnName: string; jsonPath: string }, fromAnswer: Set<string>): OutputInput {
  if (fromAnswer.has(m.jsonPath)) {
    return { key: m.jsonPath.slice(0, 200), path: m.jsonPath, columnName: m.columnName, fromAnswer: true };
  }
  const cubex = Object.entries(CUBEX_PATHS).find(([, path]) => path === m.jsonPath)?.[0];
  if (cubex) return { key: cubex, path: CLIENT_PATHS[cubex] ?? null, columnName: m.columnName };
  const key = m.jsonPath.replace(/^\$\.(output\.)?/, '').slice(0, 200) || m.jsonPath.slice(0, 200);
  return { key, path: m.jsonPath, columnName: m.columnName };
}

function recallList(config: EnrichRunConfig): ListInput | null {
  const l = config.enrichment.list;
  if (!l) return null;
  return {
    // A job that answers later stores its own size (up to 100,000), which its start sets again from its input and
    // its estimates read; planListRun doesn't check it against the results per row a list tool is given.
    dest: { sheetId: l.destSheetId }, provider: l.provider, maxItems: l.maxItems,
    fields: l.fields?.length ? l.fields.map(f => ({ ...f })) : null,
    copy: l.copy.map(c => ({ from: c.from, to: c.to, ...(c.value !== undefined ? { value: c.value } : {}),
      ...(c.clean ? { clean: c.clean } : {}), ...(c.day !== undefined ? { day: c.day } : {}),
      ...(c.stamp ? { stamp: true as const } : {}) })),
    dedupePath: l.dedupe?.path ?? null, ...(l.dedupe?.also?.length ? { dedupeAlso: [...l.dedupe.also] } : {}),
    ...(l.keep ? { keep: true } : {}), ...(l.itemsNamed ? { itemsPath: l.itemsPath } : {}),
  };
}

export function recallChoices(config: EnrichRunConfig, statusColumn: string): RecalledChoices {
  const e = config.enrichment;
  const inputs: Record<string, InputBinding> = {};
  for (const [name, template] of Object.entries(inputTemplates(config))) {
    // A list job's page size comes from its results per row.
    if (e.list && name === 'limit') continue;
    const ref = COLUMN_REF.exec(template);
    inputs[name] = ref ? { column: ref[1] } : { value: template };
  }
  return {
    toolId: e.toolId, toolName: e.toolName, preset: e.preset, columnName: statusColumn, inputs,
    cleanDomains: e.cleanDomains, providerOrder: [...e.route.prefer],
    // A verified email run's skips that only check (no finder of that name) are kept on its checks.
    skipProviders: e.route.only ? [] : [...new Set([...e.route.exclude, ...(e.email?.verifyExclude ?? [])])],
    providers: e.route.only ? [...e.route.only] : null,
    checkProviders: e.email?.verifyOnly ? [...e.email.verifyOnly] : null,
    stopAtFirst: e.route.stopAtFirst,
    email: e.email ? { accept: e.email.strategy, guess: e.email.guess, pattern: e.email.pattern } : null,
    outputs: config.responseMapping.map(m => recallOutput(m, new Set(e.answerFields ?? []))),
    conditions: config.runIf ? e.rows.where.map(c => ({ ...c })) : [],
    runIf: config.runIf ?? ruleFromConditions(e.rows.where),
    maxCostPerRowUsd: e.maxCostPerRowUsd, concurrency: config.batchSize ?? null,
    rateLimitRetries: e.rateLimitRetries ?? null, fresh: e.fresh,
    ...resultsInputsOf(config),
    list: recallList(config),
  };
}

function resultsInputsOf(config: EnrichRunConfig): { resultsInputs?: Record<string, string> } {
  const f = config.enrichment.async?.fetch;
  const picks = Object.fromEntries((f?.options ?? []).filter(o => f!.query[o.name] !== undefined)
    .map(o => [o.name, f!.query[o.name]]));
  return Object.keys(picks).length ? { resultsInputs: picks } : {};
}

// The same enrichment on the column it made, on other rows. The run limit is
// the one the confirm quoted, else sized to the rows this run takes; the
// concurrency the caller's, else the column's own.
export function rerunInput(
  c: RecalledChoices, rows: EnrichRunInput['rows'],
  spendLimitUsd: number | null = null, rowGeneration: number | null = null, concurrency: number | null = null,
): EnrichRunInput {
  return {
    toolId: c.toolId, preset: c.preset, columnName: c.columnName, continueColumn: true, inputs: c.inputs,
    cleanDomains: c.cleanDomains, providerOrder: c.providerOrder, skipProviders: c.skipProviders,
    providers: c.providers, checkProviders: c.checkProviders,
    stopAtFirst: c.stopAtFirst, email: c.email, outputs: c.outputs, rows, conditions: c.conditions, runIf: c.runIf,
    maxCostPerRowUsd: c.maxCostPerRowUsd, spendLimitUsd, concurrency: concurrency ?? c.concurrency,
    rateLimitRetries: c.rateLimitRetries ?? null, fresh: c.fresh,
    ...(c.resultsInputs ? { resultsInputs: c.resultsInputs } : {}),
    rowGeneration, list: c.list,
  };
}

// The estimate's list part for a column's own setup (reruns, auto-run's notices).
export function estimateListOf(c: RecalledChoices): EstimateList | null {
  if (!c.list) return null;
  return {
    provider: c.list.provider, maxItems: c.list.maxItems,
    destSheetId: 'sheetId' in c.list.dest ? c.list.dest.sheetId : null,
  };
}
