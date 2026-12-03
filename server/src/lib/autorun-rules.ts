// What auto-run reads and which rows it fills (pure). Auto-run fills a row once:
// a new row, or one whose inputs just got filled, while its status cell is
// still empty (a ❌ row counts too when an input is written: a fixed input gets
// another try). A row whose cell says it ran (✅, ⏭️) or is running (⏳) is
// left alone, so edits never re-run it and A<->B chains end.
import { goneColumnsOf, templateTokenIs } from './template-token-match';
import { extractTemplateTokenNames, TEMPLATE_TOKEN_RE, type HTTPAPIConfig } from './http-request-template';
import { inputTemplates, isEnrichmentConfig, type EnrichCondition } from './enrich-run-config';
import { buildRequest } from './enrich-request';
import { passesRunConditions, holdsRunMarker, trimBlank, FAILED_MARK } from './enrich-seed';
import { isConditionNotMet } from './run-markers';
import { ruleColumns, type RuleNode } from './run-condition';
import { isWaterfallConfig } from './waterfall/config';
import { waterfallRowCanRun } from './waterfall/rows';
import { resolveColumn } from './waterfall/inputs';
import { cellOf } from './row-cell';

export type AutorunKind = 'enrichment' | 'http' | 'waterfall' | 'clean' | 'formula' | 'lookup';

const COLUMN_REF = /^\{\{(.+)\}\}$/;

// The parts of an HTTP request that hold template tokens.
function requestParts(config: HTTPAPIConfig): string[] {
  const rc = config.requestConfig;
  const parts: unknown[] = [rc?.url, rc?.body];
  if (rc?.headers && typeof rc.headers === 'object') {
    for (const [k, v] of Object.entries(rc.headers)) parts.push(k, v);
  }
  return parts.filter((p): p is string => typeof p === 'string');
}

// The column a token names, as the run resolves it (exact, any case, or normalized).
const columnFor = (name: string, columns: string[]): string | undefined =>
  columns.find(c => templateTokenIs(name, c));

// The sheet columns a request reads. An enrichment's inputs (a waterfall's
// too) name their column exactly ({{Website}}), kept even when the column is
// gone so auto-run can say so. An HTTP request's tokens resolve as the run resolves them (exact, any
// case, or normalized); a token matching no column is a saved key or a URL
// path, not an input.
export function requestColumns(config: HTTPAPIConfig, columns: string[]): string[] {
  const out = new Set<string>();
  if (isWaterfallConfig(config)) {
    // A waterfall reads its inputs' columns as its run does (lib/waterfall/inputs.ts);
    // one whose column is gone reads empty, so it's not one auto-run waits for.
    const gone = goneColumnsOf(config.requestConfig);
    for (const t of Object.values(inputTemplates(config))) {
      const ref = COLUMN_REF.exec(t);
      const col = ref && !gone.includes(ref[1]) ? resolveColumn(ref[1], columns) : null;
      if (col) out.add(col);
    }
    return [...out];
  }
  if (isEnrichmentConfig(config)) {
    for (const t of Object.values(inputTemplates(config))) {
      const ref = COLUMN_REF.exec(t);
      if (ref) out.add(ref[1]);
    }
    return [...out];
  }
  for (const part of requestParts(config)) {
    for (const name of extractTemplateTokenNames(part)) {
      const col = columnFor(name, columns);
      if (col) out.add(col);
    }
  }
  return [...out];
}

// What a request reads that isn't there, or null. Turning auto-run on and its
// tick (services/autorun-loop.ts) ask the same. `before`: the columns the
// auto-run watched until now, and the ones its request read that were deleted
// (lib/template-token-match.ts). One of those gone is gone, even when a saved key
// has its name: the run never sends that key in its place, it refuses the row.
// Then an HTTP request's {{name}} must name a column or a saved key the run may
// use (`keys`): the run refuses every row on one that names neither.
export function missingRequestRead(
  config: HTTPAPIConfig, columns: string[], before: string[], keys: Set<string>,
): string | null {
  // A waterfall's input whose column is gone reads empty: its rows run the
  // steps they still have inputs for (lib/waterfall/inputs.ts).
  if (isWaterfallConfig(config)) return null;
  const was = [...before, ...goneColumnsOf(config.requestConfig)];
  const gone = requestColumns(config, [...columns, ...was]).find(c => !columns.includes(c));
  if (gone || isEnrichmentConfig(config)) return gone ?? null;
  for (const part of requestParts(config)) {
    for (const m of part.matchAll(TEMPLATE_TOKEN_RE)) {
      const name = m[1]?.trim();
      if (name && !columnFor(name, columns) && !keys.has(name)) return name;
    }
  }
  return null;
}

// Everything a row change can matter through: the request's columns and the
// "Only run if" columns (the condition list's and the rule's). markAutorunInputs
// watches these.
export function watchedColumns(requestCols: string[], where: EnrichCondition[], rule: string | null = null): string[] {
  return [...new Set([...requestCols, ...where.map(c => c.column), ...(rule ? ruleColumns(rule) : [])])];
}

export interface CandidatePlan {
  kind: AutorunKind;
  statusColumn: string;
  config: HTTPAPIConfig;
  columns: string[];          // the sheet's column registry
  requestCols: string[];      // HTTP: every one must be filled
  where: EnrichCondition[];
  rule: RuleNode | null;      // auto-run's "Only run if" rule
}

// take: run it. done: its status says it ran or is running (forget it).
// waiting: an input is empty or "Only run if" fails (it comes back when one of
// them is written).
export type CandidateVerdict = 'take' | 'done' | 'waiting';

// A cell holding a run's own marker reads as empty: another run is still
// filling it (⏳), its run found nothing (⏭️) or failed (❌), or its rows are
// being added elsewhere (➕). Those are Cubex's words, not data, so they never
// count as an input (an HTTP column must not send "❌ Error" as a lead).
// Object.fromEntries defines each key, so a "__proto__" column keeps its cell.
const settled = (data: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(data).map(([k, v]) => [k, holdsRunMarker(v ?? '') ? '' : v]));

// Whether the row's status cell says it ran or is running (candidateVerdict's 'done'). A row an "Only run if" kept
// out of a run wasn't run: it goes on waiting.
export function hasRun(data: Record<string, string>, statusColumn: string, failedCounts: boolean): boolean {
  const status = trimBlank(data[statusColumn] ?? '');
  return status !== '' && !isConditionNotMet(status) && !(failedCounts && status.startsWith(FAILED_MARK));
}

export function candidateVerdict(
  data: Record<string, string>, p: CandidatePlan, failedCounts: boolean,
): CandidateVerdict {
  if (hasRun(data, p.statusColumn, failedCounts)) return 'done';
  const live = settled(data);
  if (!passesRunConditions(live, p.where, p.rule)) return 'waiting';
  // A waterfall takes a row once some step has its inputs.
  if (isWaterfallConfig(p.config)) return waterfallRowCanRun(p.config, live, p.columns) ? 'take' : 'waiting';
  if (!isEnrichmentConfig(p.config)) {
    return p.requestCols.every(c => trimBlank(cellOf(live, c)) !== '') ? 'take' : 'waiting';
  }
  const e = p.config.enrichment;
  const built = buildRequest(e.toolSnapshot, inputTemplates(p.config), live, {
    cleanDomains: e.cleanDomains, columns: p.columns,
  });
  // A value the tool can't take still runs: its row shows why (❌), as in a run.
  return !built.ok && 'missing' in built ? 'waiting' : 'take';
}

const rowsText = (n: number) => `${n.toLocaleString('en-US')} row${n === 1 ? '' : 's'}`;

// The 409 a sort, row delete, transfer or column change gets while an auto-run
// run is on the sheet (the sheet then yields: lib/sheet-yield.ts).
export function autorunBusyMessage(kind: AutorunKind, column: string, rows: number): string {
  const doing = kind === 'enrichment' || kind === 'waterfall'
    ? `Auto-run is ${kind === 'waterfall' ? 'filling' : 'enriching'} ${rowsText(rows)} in ${column}.`
    : `Auto-run is running ${column} on ${rowsText(rows)}.`;
  return `${doing} Try again in a moment, or pause auto-run.`;
}
