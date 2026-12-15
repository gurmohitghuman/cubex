// The `enrichment` block an enrichment run keeps in http_runs.config (pure).
// The rest of the config is a normal HTTP config, so rename, delete, locked
// columns, placeholders, resume and SSE work unchanged: the input templates
// ({{Column}}) sit in requestConfig.body as JSON {input: template}, and the
// output columns in responseMapping. Everything a worker needs is frozen at
// start (the tool, provider names and route headers), so a run never reads
// the catalog mid-way and a resume calls exactly what the start priced.
import type { RequestTool } from './enrich-request';
import type { EmailStrategy } from './enrich-email-status';
import type { EnrichTool } from './enrich-tool';
import type { HTTPAPIConfig } from './http-request-template';
import type { EnrichListConfig } from './enrich-list';
import type { AsyncTool } from './enrich-async-tool';
import { providerListOf } from './enrich-provider-list';
import {
  ENRICH_DEFAULT_CONCURRENCY, ENRICH_PROVIDER_RATE_RETRIES, ENRICH_PROVIDER_RATE_RETRIES_MAX, HTTP_MAX_CONCURRENCY,
} from './constants';

// Which rows a run takes: a scope (every row, the saved filter's rows, the
// selected rows) narrowed, on a column a run already made, by the status cell:
// empty (not enriched yet), empty or skipped or failed (without a result),
// failed, holding a result made from input cells that changed since
// (out_of_date, lib/run-inputs), or not enriched yet or out of date (the column
// menu's "Run N empty or out-of-date rows"). 'any' takes every row in scope again.
export type EnrichRowsMode = 'all' | 'filter' | 'selected';
export type EnrichRowsStatus =
  | 'any' | 'not_enriched' | 'no_result' | 'failed' | 'out_of_date' | 'empty_or_out_of_date';
export const ENRICH_ROWS_STATUSES: readonly EnrichRowsStatus[] = [
  'any', 'not_enriched', 'no_result', 'failed', 'out_of_date', 'empty_or_out_of_date',
];
export const ENRICH_ROWS_STATUS_WORDS = 'any, not_enriched, no_result, failed, out_of_date or empty_or_out_of_date';
// The statuses that ask whether a row's result is out of date (read in SQL by the caller).
export const statusReadsStale = (s: EnrichRowsStatus): boolean => s === 'out_of_date' || s === 'empty_or_out_of_date';
export interface EnrichCondition {
  column: string; op: 'not_empty' | 'empty' | 'eq' | 'neq' | 'contains' | 'gt' | 'lt'; value: string;
}

// only: the waterfall's provider list as this run read it (lib/enrich-provider-list.ts); reruns, auto-run and
// setups ask the same list. Absent on runs from before lists (they asked every provider not excluded).
export interface EnrichRoute { prefer: string[]; exclude: string[]; stopAtFirst: boolean; only?: string[] }

export interface EnrichEmailLoop {
  strategy: EmailStrategy;
  guess: boolean;
  pattern: string;
  verifyTool: RequestTool;
  verifyExclude: string[];
  verifyOnly?: string[];   // the checks' provider list, as route.only is the finds'
  verifyKind: 'waterfall' | 'single';
}

export interface EnrichmentBlock {
  v: 1;
  toolId: string;
  toolName: string;
  kind: 'waterfall' | 'single';
  preset: 'verified_email' | null;
  toolSnapshot: RequestTool;
  providerNames: Record<string, string>;
  route: EnrichRoute;
  cleanDomains: boolean;
  fresh: boolean;
  // This run alone calls every row, reusing no earlier found answer
  // (services/enrich-reuse.ts); reruns and auto-run don't repeat it.
  noReuse?: boolean;
  // Retries on provider 429s (0..ENRICH_PROVIDER_RATE_RETRIES_MAX), for each row's call (a verified email
  // row's finds and checks share one count); absent: ENRICH_PROVIDER_RATE_RETRIES.
  rateLimitRetries?: number;
  // The per-row cap sent as X-Treg-Route-Max-Cost (the email loop's budget for
  // all its calls); null for a tool with no known price, which the provider bills.
  maxCostPerRowUsd: number | null;
  spendLimitUsd: number | null;
  rows: { mode: EnrichRowsMode; status?: EnrichRowsStatus; test: number | null; where: EnrichCondition[] };
  email: EnrichEmailLoop | null;
  // Output paths added with "Add as column" from a stored answer (answer-field-add.ts):
  // read from answers, not the tool's listed outputs, so a rerun keeps them
  // without checking them against the catalog.
  answerFields?: string[];
  // A list job: each result becomes a row in another sheet (lib/enrich-list.ts).
  list?: EnrichListConfig;
  // A tool that answers later (async): how each row's job is followed, frozen at start (lib/enrich-async-tool.ts).
  async?: AsyncTool;
}

export type EnrichRunConfig = HTTPAPIConfig & { enrichment: EnrichmentBlock };

// Rows a run keeps out at once: its own (config.batchSize, set at start), else
// the default, never above the HTTP fan-out cap.
export function enrichConcurrency(config: { batchSize?: number }): number {
  return Math.max(1, Math.min(config.batchSize ?? ENRICH_DEFAULT_CONCURRENCY, HTTP_MAX_CONCURRENCY));
}

// Retries a call gets when providers answer 429: the run's own (0..ENRICH_PROVIDER_RATE_RETRIES_MAX), else the default.
export function enrichRateLimitRetries(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return ENRICH_PROVIDER_RATE_RETRIES;
  return Math.max(0, Math.min(value, ENRICH_PROVIDER_RATE_RETRIES_MAX));
}

export function isEnrichmentConfig(config: unknown): config is EnrichRunConfig {
  const e = (config as { enrichment?: unknown } | null)?.enrichment;
  return !!e && typeof e === 'object' && (e as { v?: unknown }).v === 1;
}

// The list part of a stored config, when the run adds its results as rows.
export function listOf(config: unknown): EnrichListConfig | null {
  return isEnrichmentConfig(config) && config.enrichment.list ? config.enrichment.list : null;
}

// The input templates, {input name: "{{Column}}" or a fixed value}.
export function inputTemplates(config: HTTPAPIConfig): Record<string, string> {
  try {
    const parsed = JSON.parse(config.requestConfig.body ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch { return {}; }
}

export function requestToolOf(tool: EnrichTool): RequestTool {
  return {
    id: tool.id, method: tool.method, inputs: tool.inputs, identitySets: tool.identitySets,
    derive: tool.derive, queryArrayEncoding: tool.queryArrayEncoding,
    ...((tool.missStatuses ?? []).includes(404) ? { missStatuses: [404] } : {}),
  };
}

// Route headers for a waterfall. Exclude is per provider: a provider is left
// out when none of its endpoints can run (not in the list, switched off,
// answers later such as wiza's async finders, or retired), so treg never calls
// it. Prefer is the user's order of the providers left on; the rest go in
// treg's own order. treg has no header that names the only providers to ask
// (its routing guide documents Prefer and Exclude), so a list is sent as the
// exclusion of everything the catalog lists outside it, as the run starts.
export function routeFor(
  tool: EnrichTool, order: string[], skip: string[], stopAtFirst: boolean, providers?: string[] | null,
): EnrichRoute {
  const list = providerListOf(tool, providers, skip);
  if (!list || !tool.providers) return { prefer: [], exclude: [], stopAtFirst: false };
  const listed = new Set(list);
  const all = new Set(tool.providers.map(p => p.provider.toLowerCase()));
  const on = new Set(tool.providers
    .filter(p => !p.unavailable && listed.has(p.provider.toLowerCase())).map(p => p.provider.toLowerCase()));
  const exclude = [...all].filter(p => !on.has(p)).sort();
  const prefer = [...new Set(order.map(s => s.toLowerCase()))].filter(p => on.has(p));
  return { prefer, exclude, stopAtFirst, only: list };
}

export function providerNamesOf(...tools: EnrichTool[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of tools) for (const p of t.providers ?? []) if (p.name) out[p.provider.toLowerCase()] = p.name;
  return out;
}

// Paths Cubex fills itself (not treg's answer): "Found by" as a display name,
// and the email loop's verdicts.
export const CUBEX_PATHS = {
  found_by: '$._cubex.found_by',
  email: '$._cubex.email',
  email_status: '$._cubex.email_status',
  checked_by: '$._cubex.checked_by',
} as const;
