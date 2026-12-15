// Over 200 lines: every waterfall_column argument mapped to the start request in one place.
// waterfall_column's arguments (MCP, and the body of POST /api/v1/sheets/:id/
// waterfall-columns) as the app's start request (lib/waterfall/input.ts),
// pure. A name Cubex doesn't know is refused at every level, never dropped (a
// misspelled estimate_only must not start a paid run). Run again on a column
// (add_to_column) with no inputs or steps given, its own are used; a step
// given without an id keeps the id of the column's step with the same label,
// so its column stays the same. An HTTP step sent back with values a setup
// read hid gets its stored ones (lib/waterfall/agent-mask.ts).
import { strayKey } from '../enrich-agent-args';
import { ENRICH_TEST_ROWS } from '../constants';
import { RESULT_INFO, isResultType } from './result-type';
import { INPUT_KEY_PATTERN } from './inputs';
import type { WaterfallRunInput } from './input';
import { newStepId, type HttpChoices, type WaterfallRunConfig } from './config';
import { restoreMaskedStep } from './agent-mask';
import { TEMPLATE_IDS, templateOf, type WaterfallTemplate } from './templates';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

export const AGENT_TOP = ['sheet_id', 'column_name', 'add_to_column', 'result_type', 'phone', 'inputs', 'steps',
  'answered_by_column', 'hide_step_columns', 'rows', 'test', 'use_sheet_filter', 'target_row_ids', 'run_if',
  'spend_limit_usd', 'concurrency', 'rate_limit_retries', 'fresh', 'estimate_only', 'idempotency_key', 'webhook_id',
  'auto_run', 'action', 'dry_run', 'test_step', 'template', 'save_only'];
const STEP_KEYS: Record<string, string[]> = {
  enrichment: ['tool_id', 'inputs', 'value_path', 'provider_order', 'skip_providers', 'providers', 'stop_at_first',
    'max_cost_usd'],
  ai: ['prompt', 'model', 'web_search', 'web_fetch'],
  http: ['method', 'url', 'headers', 'body', 'value_path', 'retries'],
  formula: ['formula'],
  lookup: ['other_sheet_id', 'match_column', 'match', 'input', 'return_column'],
};
const COMMON = ['id', 'label', 'on', 'requires', 'kind', 'check'];
// Which of a continued column's rows run: run_enrichment's words, or control_run's.
const STATUS: Record<string, string> = {
  any: 'any', not_enriched: 'not_enriched', no_result: 'no_result', failed: 'failed',
  out_of_date: 'out_of_date', empty_or_out_of_date: 'empty_or_out_of_date',
  empty: 'not_enriched', errored: 'failed', missing: 'no_result', all: 'any',
};

const words = (key: string): string => key.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());

function labelOf(key: string, resultType: unknown): string {
  const known = isResultType(resultType) ? RESULT_INFO[resultType].inputs.find(i => i.key === key) : undefined;
  const any = Object.values(RESULT_INFO).flatMap(r => r.inputs).find(i => i.key === key);
  return known?.label ?? any?.label ?? words(key);
}

function inputsOf(v: unknown, resultType: unknown): unknown[] | string {
  if (!isObj(v)) {
    return 'inputs must map input keys (such as full_name) to a column name, {"column": ...} or {"value": ...}.';
  }
  return Object.entries(v).map(([key, src]) => {
    if (!INPUT_KEY_PATTERN.test(key)) return { key, label: key, source: null };
    const source = typeof src === 'string' ? { column: src } : src === null ? null : src;
    return { key, label: labelOf(key, resultType), source };
  });
}

function stepOf(v: unknown, i: number): { ok: Json } | { error: string } {
  const where = `steps[${i}]`;
  if (!isObj(v)) return { error: `${where} must be an object.` };
  const kind = typeof v.kind === 'string' ? v.kind : '';
  const own = STEP_KEYS[kind];
  if (!own) return { error: `${where}.kind is enrichment, ai, http, formula or lookup.` };
  const stray = strayKey(v, [...COMMON, ...own], where);
  if (stray) return { error: stray };
  const choices: Json = kind === 'enrichment' ? {
    kind, toolId: v.tool_id, inputs: v.inputs, valuePath: v.value_path, providerOrder: v.provider_order,
    providers: listOf(v), skipProviders: v.skip_providers, stopAtFirst: v.stop_at_first,
    maxCostUsd: v.max_cost_usd,
  } : kind === 'ai' ? { kind, prompt: v.prompt, model: v.model, webSearch: v.web_search, webFetch: v.web_fetch }
    : kind === 'formula' ? { kind, formula: v.formula }
      : kind === 'lookup' ? {
        kind, sheetId: v.other_sheet_id, matchColumn: v.match_column, mode: v.match, inputKey: v.input,
        returnColumn: v.return_column,
      } : {
        kind, method: v.method, url: v.url, headers: v.headers, body: v.body, valuePath: v.value_path,
        retries: v.retries,
      };
  for (const [k, val] of Object.entries(choices)) if (val === undefined) delete choices[k];
  const check = v.check ? checkOf(v.check, where) : { ok: null };
  if ('error' in check) return check;
  const keep = check.ok ? { check: check.ok } : {};
  return { ok: { id: v.id, label: v.label, on: v.on, requires: v.requires, choices, ...keep } };
}

// The step's provider list: providers as given (null: every provider, a step from before lists as describe gives
// it back), else provider_order (only those providers, in that order); neither: every provider. The start checks
// the names.
const listOf = (v: Json): unknown => ('providers' in v ? v.providers
  : Array.isArray(v.provider_order) && v.provider_order.length ? v.provider_order : undefined);

// A verify check's provider_order and skip_providers in the start request's names; any other check goes as given.
function checkOf(v: unknown, where: string): { ok: unknown } | { error: string } {
  if (!isObj(v) || v.kind !== 'verify') return { ok: v };
  const stray = strayKey(v, ['kind', 'accept', 'provider_order', 'skip_providers', 'providers'], `${where}: check`);
  if (stray) return { error: stray };
  const out: Json = {
    kind: v.kind, accept: v.accept, providerOrder: v.provider_order, providers: listOf(v),
    skipProviders: v.skip_providers,
  };
  for (const [k, val] of Object.entries(out)) if (val === undefined) delete out[k];
  return { ok: out };
}

// dry_run: true runs a few rows for real and writes nothing; test_step (a
// step's label or id) runs that step alone. A new step it names gets its id
// here, so the dry run can name it.
function dryOf(a: Json, steps: unknown): { ok: Json | null } | { error: string } {
  if (a.dry_run !== undefined && typeof a.dry_run !== 'boolean') return { error: 'dry_run is true or false.' };
  if (a.test_step !== undefined && a.dry_run !== true) return { error: 'test_step goes with dry_run: true.' };
  if (a.dry_run !== true) return { ok: null };
  if (a.test_step === undefined) return { ok: { rowIds: null, only: null } };
  const list = Array.isArray(steps) ? steps as Json[] : [];
  const want = String(a.test_step).toLowerCase();
  const hit = list.find(s => s.id === a.test_step)
    ?? list.find(s => typeof s.label === 'string' && s.label.toLowerCase() === want);
  if (!hit) return { error: `test_step "${String(a.test_step)}" names no step: give its label or its id.` };
  if (typeof hit.id !== 'string' || !hit.id) {
    hit.id = newStepId(new Set(list.map(s => s.id).filter((id): id is string => typeof id === 'string')));
  }
  return { ok: { rowIds: null, only: hit.id } };
}

// A starter waterfall (lib/waterfall/templates.ts) for a new column: its
// result type and steps (copies: a test_step names one by giving it an id),
// the inputs the agent mapped laid over its own (unmapped ones stay, for the
// steps that require them).
function templateFor(a: Json, cont: boolean): { ok: WaterfallTemplate | null } | { error: string } {
  if (a.template === undefined) return { ok: null };
  const t = templateOf(a.template);
  if (!t) return { error: `template is ${TEMPLATE_IDS.join(' or ')}.` };
  if (cont) return { error: 'A template starts a new column: leave out add_to_column.' };
  if (a.result_type !== undefined && a.result_type !== t.resultType) {
    return { error: `The ${t.id} template finds result_type ${t.resultType}.` };
  }
  const keys = t.inputs.map(i => i.key);
  if (a.inputs === undefined) {
    return {
      error: `Map the template's inputs to your columns, such as {"full_name": "Name", "domain": "Website"} `
        + `(it reads ${keys.join(', ')}).`,
    };
  }
  // Its own steps read only its own inputs: another key is a misspelling, not an extra input.
  const other = isObj(a.inputs) && a.steps === undefined ? Object.keys(a.inputs).find(k => !keys.includes(k)) : null;
  if (other) return { error: `"${other}" isn't one of the ${t.id} template's inputs (${keys.join(', ')}).` };
  return { ok: { ...t, steps: structuredClone(t.steps) } };
}

const withTemplateInputs = (t: WaterfallTemplate, given: unknown[]): unknown[] => [
  ...t.inputs.map(i => given.find(g => (g as { key?: unknown }).key === i.key) ?? { ...i, source: null }),
  ...given.filter(g => !t.inputs.some(i => i.key === (g as { key?: unknown }).key)),
];

export function agentWaterfallBody(
  a: Json, prior: WaterfallRunConfig | null, recalled: WaterfallRunInput | null,
  target: { rowIndexes: number[] | null; generation: number | null },
): { ok: Json } | { error: string } {
  const stray = strayKey(a, AGENT_TOP, '');
  if (stray) return { error: `${stray} Nothing was started.` };
  const cont = a.add_to_column === true;
  if (cont && !recalled) return { error: `"${String(a.column_name)}" isn't a waterfall column to add to.` };
  const template = templateFor(a, cont);
  if ('error' in template) return template;
  const tpl = template.ok;
  const resultType = a.result_type ?? recalled?.resultType ?? tpl?.resultType;
  let inputs: unknown = recalled?.inputs;
  if (a.inputs !== undefined) {
    const got = inputsOf(a.inputs, resultType);
    if (typeof got === 'string') return { error: got };
    inputs = tpl ? withTemplateInputs(tpl, got) : got;
  }
  let steps: unknown = recalled?.steps ?? tpl?.steps;
  if (a.steps !== undefined) {
    if (!Array.isArray(a.steps)) return { error: 'steps must be a list.' };
    const out: Json[] = [];
    for (const [i, s] of a.steps.entries()) {
      const r = stepOf(s, i);
      if ('error' in r) return r;
      out.push(r.ok);
    }
    // A step given without an id keeps its column's step of the same label.
    const used = new Set(out.map(s => s.id).filter(Boolean));
    for (const s of out) {
      if (s.id || typeof s.label !== 'string' || !prior) continue;
      const same = prior.waterfall.steps.find(p => p.label.toLowerCase() === (s.label as string).toLowerCase()
        && !used.has(p.id));
      if (same) { s.id = same.id; used.add(same.id); }
    }
    for (const [i, s] of out.entries()) {
      const c = s.choices as Json;
      if (c.kind !== 'http') continue;
      const p = prior?.waterfall.steps.find(x => x.id === s.id && x.choices?.kind === 'http');
      const problem = restoreMaskedStep(c, (p?.choices as HttpChoices | undefined) ?? null, `steps[${i}]`);
      if (problem) return { error: problem };
    }
    steps = out;
  }
  const dry = dryOf(a, steps);
  if ('error' in dry) return dry;
  if (a.auto_run !== undefined && !isObj(a.auto_run)) return { error: 'auto_run must be {enabled, daily_cap_usd?}.' };
  const status = a.rows === undefined ? (cont ? 'not_enriched' : 'any') : STATUS[String(a.rows)];
  if (!status) {
    return { error: 'rows is not_enriched, no_result, failed, out_of_date, empty_or_out_of_date or any (which rows '
      + 'of the column run).' };
  }
  if (a.test !== undefined && a.test !== true && a.test !== false
    && !(typeof a.test === 'number' && Number.isInteger(a.test) && a.test >= 1)) {
    return { error: 'test is true (the first 5 rows) or a number of rows.' };
  }
  const test = a.test === true ? ENRICH_TEST_ROWS : typeof a.test === 'number' ? a.test : null;
  const filter = a.use_sheet_filter === true;
  return {
    ok: {
      columnName: a.column_name, continueColumn: cont, resultType, phone: a.phone ?? recalled?.phone ?? undefined,
      inputs, steps, answeredBy: a.answered_by_column ?? recalled?.answeredBy, runIf: a.run_if,
      hideStepColumns: a.hide_step_columns ?? recalled?.hideStepColumns,
      rows: {
        mode: target.rowIndexes ? 'selected' : filter ? 'filter' : 'all', status, test,
        ...(target.rowIndexes ? { rowIndexes: target.rowIndexes } : {}),
      },
      spendLimitUsd: a.spend_limit_usd, concurrency: a.concurrency,
      rateLimitRetries: a.rate_limit_retries !== undefined ? a.rate_limit_retries : recalled?.rateLimitRetries,
      fresh: a.fresh,
      rowGeneration: target.generation, ...(dry.ok ? { dry: dry.ok } : {}),
    },
  };
}
