// Over 200 lines: validates every enrichment run choice against treg's live catalog and builds the frozen config.
// Turns a run-start request into the run's stored config, checked against the
// tool as treg's catalog describes it right now (catalog drift: a retired tool
// or an output the tool no longer has is refused here, so cells never quietly
// turn empty). Prices and the default caps come from the same functions as the
// drawer's estimate, so the run spends what the estimate said it could.
import { ENRICH_ASYNC_MAX_ROWS, ENRICH_FEATURED, ENRICH_VERIFY_TOOL_ID, TREG_BASE_URL } from '../lib/constants';
import { toolTitle } from '../lib/enrich-tool-label';
import {
  defaultEmailLoopCap, defaultMaxCostPerRow, dialOf, knownCallHold, noProviderCanRun, reservedRows, unpricedCapNote,
  verifyPick, type ProviderPick,
} from '../lib/enrich-estimate';
import { checkStepProviders, type SavedProviderNames } from '../lib/enrich-provider-names';
import { listWithoutPlan, NO_PLAN_FOR_LIST } from '../lib/enrich-provider-list';
import { missingInputs } from '../lib/enrich-request';
import { validateHttpJsonPath } from '../lib/jsonpath-extract';
import {
  CUBEX_PATHS, providerNamesOf, requestToolOf, routeFor, type EnrichRunConfig, type EnrichmentBlock,
} from '../lib/enrich-run-config';
import type { EnrichRunInput } from '../lib/enrich-run-input';
import type { HTTPRequestConfig, ResponseMapping } from '../lib/http-request-template';
import type { EnrichTool } from '../lib/enrich-tool';
import { getTool } from './enrich-catalog';
import { listRowPrices, planListRun, type ListPlan } from './enrich-list-build';
import type { RunFail } from './run-shared';
import { jsonTemplateColumns } from '../lib/enrich-template';
import { asyncRunOf } from '../lib/enrich-async-build';

// A job's results per row (a tool that answers later): the rows its dial asks for, else its most.
const asyncMaxItems = (tool: EnrichTool, dial: string | undefined): number =>
  Math.min(reservedRows(tool, dial) ?? tool.price.reserve?.max ?? ENRICH_ASYNC_MAX_ROWS, ENRICH_ASYNC_MAX_ROWS);
const EMAIL_KEYS = new Set(['email', 'email_status', 'found_by', 'checked_by']);
const bad = (message: string): RunFail => ({ fail: 'bad_request', message });
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

function outputMapping(input: EnrichRunInput, tool: EnrichTool): ResponseMapping[] | RunFail {
  const known = new Set(tool.outputs.map(o => o.path));
  const mapping: ResponseMapping[] = [];
  for (const o of input.outputs) {
    let jsonPath: string;
    if (o.fromAnswer && o.path) {
      // Added from a stored answer: no listed output to check it against.
      jsonPath = o.path;
    } else if (input.preset === 'verified_email') {
      if (!EMAIL_KEYS.has(o.key)) return bad(`Verified work email can't add "${o.key}" as a column.`);
      jsonPath = CUBEX_PATHS[o.key as keyof typeof CUBEX_PATHS];
    } else if (o.key === 'found_by' && tool.kind === 'waterfall') {
      jsonPath = CUBEX_PATHS.found_by;
    } else {
      if (!o.path || !known.has(o.path)) {
        return bad(`"${o.columnName}" reads a field this tool doesn't return anymore. Pick the outputs again.`);
      }
      jsonPath = o.path;
    }
    const check = validateHttpJsonPath(jsonPath);
    if (!check.ok) return bad(`"${o.columnName}": ${check.reason}`);
    mapping.push({ columnName: o.columnName, jsonPath });
  }
  return mapping;
}

// A verified email's checks: excluded as the run's skips and the checks' list say, and that list kept so reruns
// check with the same providers (none of the run's provider order: that is for its finds).
function verifyRouteOf(verify: EnrichTool, input: EnrichRunInput): { verifyExclude: string[]; verifyOnly?: string[] } {
  const route = routeFor(verify, [], input.skipProviders, false, input.checkProviders);
  return { verifyExclude: route.exclude, ...(route.only ? { verifyOnly: route.only } : {}) };
}

function answerFieldsOf(input: EnrichRunInput): { answerFields?: string[] } {
  const paths = [...new Set(input.outputs.filter(o => o.fromAnswer && o.path).map(o => o.path as string))];
  return paths.length ? { answerFields: paths } : {};
}

function inputTemplatesFor(
  input: EnrichRunInput, tool: EnrichTool, columns: string[],
): { templates: Record<string, string> } | RunFail {
  const declared = new Set(tool.inputs.map(i => i.name));
  const have = new Set(columns);
  const templates: Record<string, string> = {};
  for (const [name, b] of Object.entries(input.inputs)) {
    if (!declared.has(name)) return bad(`This tool has no input "${name}" anymore. Pick the inputs again.`);
    if ('column' in b) {
      if (!have.has(b.column)) return bad(`The column "${b.column}" isn't in this sheet anymore.`);
      if (/[{}]/.test(b.column)) {
        return bad(`Rename the column "${b.column}" first: names with { or } can't be inputs.`);
      }
      templates[name] = `{{${b.column}}}`;
    } else {
      // A JSON template (a Find jobs table's own, saved again from the drawer) reads only columns the sheet has.
      const gone = jsonTemplateColumns(b.value).find(c => !have.has(c));
      if (gone) return bad(`The column "${gone}" isn't in this sheet anymore.`);
      templates[name] = b.value;
    }
  }
  return { templates };
}

export async function buildEnrichmentConfig(
  input: EnrichRunInput, columns: string[], rowsUpperBound: number, saved?: SavedProviderNames,
): Promise<{ ok: EnrichRunConfig; ignored?: string[] } | RunFail> {
  const found = await getTool(input.toolId);
  if (!('ok' in found)) {
    const gone = found.fail === 'not_found' || found.fail === 'hidden';
    return bad(gone ? `${found.message} Pick another tool.` : found.message);
  }
  const tool = found.ok;
  // A waterfall that lists, or a job whose results come as a file, only adds rows. A job that answers later with its
  // results in its answer may fill the row instead, as a tool that answers at once does.
  if (!input.list && tool.list && (tool.kind === 'waterfall' || tool.async?.file)) {
    return bad('This job adds its results as rows. Pick the sheet they go to.');
  }
  // A job that adds rows may also fill columns of the row that asked, from the
  // same answer (its fields outside the list), but not as a preset.
  if (input.list && input.preset) return bad("A job that adds rows can't run as a preset.");
  let verify: EnrichTool | null = null;
  if (input.preset === 'verified_email') {
    if (tool.capability !== 'people.email.find' || tool.kind !== 'waterfall') {
      return bad('Verified work email runs on the email finder only.');
    }
    const v = await getTool(ENRICH_VERIFY_TOOL_ID);
    if (!('ok' in v)) return bad(`Can't load the email checker: ${v.message}`);
    verify = v.ok;
  }
  const providers = checkStepProviders({
    order: input.providerOrder, skip: input.skipProviders,
    orderTools: [tool], skipTools: verify ? [tool, verify] : [tool], saved, list: input.providers,
  });
  if (providers.error) return bad(providers.error);
  if (listWithoutPlan(tool, input.providers) || (verify && listWithoutPlan(verify, input.checkProviders))) {
    return { fail: 'upstream', message: NO_PLAN_FOR_LIST };
  }
  const checks = verifyPick(input.skipProviders, input.checkProviders ?? null);
  if (verify && noProviderCanRun(verify, checks)) {
    // The run's skips keep those providers out of its checks too; its order is for the finds.
    return bad('No provider can verify the email with these switches. Switch providers on.');
  }
  const filled = inputTemplatesFor(input, tool, columns);
  if ('fail' in filled) return filled;
  const { templates } = filled;
  let list: ListPlan | null = null;
  if (input.list) {
    const planned = planListRun(tool, input.list, Object.keys(templates));
    if ('fail' in planned) return planned;
    list = planned;
    // The page size is the list's results per row (treg's "price dial").
    if (list.limitInput) templates[list.limitInput] = String(input.list.maxItems);
  }
  // A tool that answers later: its hold input fixed, its results inputs checked (lib/enrich-async-build.ts).
  const later = asyncRunOf(tool, templates, input.resultsInputs);
  if ('why' in later) return bad(later.why);
  const given = Object.keys(templates);
  const missing = missingInputs(requestToolOf(tool), new Set(given));
  if (missing) return bad(`Pick columns for ${missing}.`);
  // A per-result tool's dial as sent (lib/enrich-estimate.ts reservedRows); a list job's `limit`: its results per row.
  const dial = dialOf(tool, templates);
  const listLimit = list?.limitInput ? input.list!.maxItems : null;
  const pick: ProviderPick = list
    ? {
      skip: list.route.exclude, given, order: list.route.prefer, stopAtFirst: true,
      limit: listLimit ?? reservedRows(tool, dial),
    }
    : { providers: input.providers ?? null, skip: input.skipProviders, given, order: input.providerOrder,
      stopAtFirst: input.stopAtFirst, limit: reservedRows(tool, dial) };
  if (noProviderCanRun(tool, pick)) {
    return bad('No provider can run with these inputs and switches. Map more inputs or switch providers on.');
  }
  const mapping = outputMapping(input, tool);
  if ('fail' in mapping) return mapping;
  // A list job's outputs read the answer outside its results (those become rows).
  const at = list?.itemsPath;
  const inside = at ? mapping.find(m => m.jsonPath === at || m.jsonPath.startsWith(`${at}[`)) : undefined;
  if (inside) {
    return bad(`"${inside.columnName}" reads inside the results: keep it as a field of the new rows instead.`);
  }

  // A tool with no listed price runs on the team's own provider key: the
  // provider bills it, so there is no cap to send, and a run limit isn't sized
  // for it. One that was asked for is kept: the run stops once what treg
  // charges reaches it (lib/enrich-estimate.ts limitReached).
  const priceKnown = tool.kind === 'waterfall' || tool.price.usd !== null || tool.price.type === 'free'
    || tool.price.overflowUsd !== null;
  let cap: number | null = null;
  if (priceKnown) {
    cap = input.maxCostPerRowUsd ?? (list?.provider
      ? (await listRowPrices(tool, list.provider, given, input.list!.maxItems)).highUsd
      : verify
        ? defaultEmailLoopCap(defaultMaxCostPerRow(tool, pick), defaultMaxCostPerRow(verify, checks))
        : defaultMaxCostPerRow(tool, pick));
  }
  // A max per row under what one call holds is turned down at treg on every row: refused here, in plain words.
  const hold = input.maxCostPerRowUsd === null ? null : knownCallHold(tool, dial, listLimit);
  if (cap !== null && hold !== null && cap + 1e-9 < hold) {
    return bad(`The max per row ($${cap}) is under what one call holds at treg ($${hold}), so every row would be `
      + 'turned down. Raise it, or leave it empty for the default.');
  }
  const sized = input.spendLimitUsd ?? (cap === null ? null : round6(Math.max(rowsUpperBound, 1) * cap));
  // Under a setup's ceiling: no more than what is left of it (services/setup-ceiling.ts).
  const ceiling = input.spendCeilingUsd ?? null;
  const spendLimit = ceiling === null ? sized : Math.min(sized ?? Infinity, round6(ceiling));
  const ignored = [...providers.ignored,
    ...(cap === null && input.maxCostPerRowUsd !== null ? [unpricedCapNote(input.maxCostPerRowUsd)] : [])];
  // A micro of slack: a quoted limit is the estimate rounded to 6 decimals. Only the run's own limit: a share of a
  // setup's ceiling below one row starts, and pauses at the first row that would pay (found answers go through).
  if (cap !== null && sized !== null && sized + 1e-6 < cap) {
    return bad(`The run limit ($${sized}) is below the max per row ($${cap}), so no row could run. `
      + 'Raise the run limit.');
  }

  const enrichment: EnrichmentBlock = {
    v: 1, toolId: tool.id, kind: tool.kind, preset: input.preset,
    // The title the drawer shows ("Verified work email"), not treg's raw name.
    toolName: toolTitle(tool,
      ENRICH_FEATURED.find(j => j.id === tool.id && (j.preset ?? null) === input.preset)?.title),
    toolSnapshot: requestToolOf(tool), providerNames: providerNamesOf(tool, ...(verify ? [verify] : [])),
    route: list ? list.route
      : routeFor(tool, input.providerOrder, input.skipProviders, input.stopAtFirst, input.providers),
    ...answerFieldsOf(input),
    // The destination and its column names are settled at start (services/enrich-list-dest.ts).
    ...(list && input.list ? {
      list: {
        destSheetId: '', itemsPath: list.itemsPath, ...(list.itemsPath !== tool.list?.path ? { itemsNamed: true } : {}),
        provider: list.provider, maxItems: tool.async ? asyncMaxItems(tool, dial) : input.list.maxItems,
        fields: input.list.fields, copy: [],
        dedupe: input.list.dedupePath ? {
          path: input.list.dedupePath, ...(input.list.dedupeAlso?.length ? { also: input.list.dedupeAlso } : {}),
        } : null,
        ...(input.list.keep ? { keep: true as const } : {}),
      },
    } : {}),
    ...(later.async ? { async: later.async } : {}),
    cleanDomains: input.cleanDomains, fresh: input.fresh, ...(input.noReuse ? { noReuse: true } : {}),
    ...(typeof input.rateLimitRetries === 'number' ? { rateLimitRetries: input.rateLimitRetries } : {}),
    maxCostPerRowUsd: cap, spendLimitUsd: spendLimit,
    rows: { mode: input.rows.mode, status: input.rows.status, test: input.rows.test, where: input.conditions },
    email: verify && input.email ? {
      strategy: input.email.accept, guess: input.email.guess, pattern: input.email.pattern,
      verifyTool: requestToolOf(verify), ...verifyRouteOf(verify, input), verifyKind: verify.kind,
    } : null,
  };
  // Shown in run details only; calls are always built from the tool id and
  // TREG_BASE_URL, never from this URL. The input templates sit in body so a
  // column rename rewrites them (lib/http-columns.ts).
  const requestConfig: HTTPRequestConfig = {
    method: tool.method as HTTPRequestConfig['method'], url: `${TREG_BASE_URL}/call/${encodeURIComponent(tool.id)}`,
    headers: {}, body: JSON.stringify(templates),
  };
  // batchSize: the rows the run keeps out at once (lib/enrich-run-config.ts enrichConcurrency).
  const batch = input.concurrency === null ? {} : { batchSize: input.concurrency };
  return {
    ok: { requestConfig, responseMapping: mapping, previewSize: 5, ...batch, enrichment },
    ...(ignored.length ? { ignored } : {}),
  };
}
