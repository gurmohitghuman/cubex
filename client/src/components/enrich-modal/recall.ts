// "Edit enrichment" (pure): Set up opens with what the column was set up with
// (its newest run, server lib/enrich-run-recall.ts), laid over the defaults
// built for the tool (setup-defaults.ts), so the outputs keep the tool's labels
// and any provider treg added since shows up switched on. A recalled output the
// tool no longer returns is left out: the run would refuse it. Fields added
// from an answer ("Add as column") stay, after the tool's own, read by their path.
import type { EnrichRecalledChoices } from '@/utils/api'
import type { Condition, EnrichDraft, InputBinding, OutputPick } from './draft'
import { LIST_MAX_ITEMS, type ListDraft } from './list-draft'

// Outputs Cubex fills itself, matched by key; treg's own fields by path.
const CUBEX_KEYS = new Set(['email', 'email_status', 'found_by', 'checked_by'])

function recallOutputs(built: OutputPick[], r: EnrichRecalledChoices): OutputPick[] {
  // An answer field is never one of Cubex's own outputs (Email reads the
  // checked address, not the finder's raw one), even on the same path.
  const matches = (x: EnrichRecalledChoices['outputs'][number], o: OutputPick) => {
    if (x.fromAnswer) return !CUBEX_KEYS.has(o.key) && x.path === o.path
    return CUBEX_KEYS.has(x.key) && CUBEX_KEYS.has(o.key) ? x.key === o.key : x.path === o.path
  }
  const own = built.map(o => {
    const hit = r.outputs.find(x => matches(x, o))
    return hit ? { ...o, enabled: true, columnName: hit.columnName } : { ...o, enabled: false }
  })
  // A field added from an answer that the tool lists too is that output, ticked.
  const listed = new Set(built.filter(o => !CUBEX_KEYS.has(o.key)).map(o => o.path).filter(Boolean))
  const fromAnswer = r.outputs.filter(x => x.fromAnswer && x.path && !listed.has(x.path)).map((x, i) => ({
    // Unique, and within the run request's 200-character key.
    key: `answer${i}:${x.path}`.slice(0, 200), path: x.path, label: x.path!.replace(/^\$\.?/, ''), enabled: true,
    columnName: x.columnName, fromAnswer: true,
  }))
  return [...own, ...fromAnswer]
}

// The column's order first, then any provider it didn't list (treg added it since).
function recallOrder(built: string[], r: EnrichRecalledChoices): string[] {
  const known = new Set(built)
  const first = r.providerOrder.filter(p => known.has(p))
  return [...first, ...built.filter(p => !first.includes(p))]
}

// A list job's choices: its sheet, provider, results per row, copied columns
// and kept fields (the field list itself loads from the column's results).
function recallList(built: ListDraft | null | undefined, r: EnrichRecalledChoices): ListDraft | null {
  const l = r.list
  // A run that adds rows from a list the catalog doesn't name (itemsPath) is
  // rebuilt from the run alone: the tool reads as one that adds none.
  if (!l || (!built && !l.itemsPath)) return built ?? null
  // Cubex's own copies (cleaned, the day a row is added, a table's stamp) go back as they were, out of the lists a
  // person edits.
  const own = l.copy.filter(c => c.clean !== undefined || c.day !== undefined || c.stamp)
  const plain = l.copy.filter(c => !own.includes(c))
  const renamed = plain.filter(c => c.value === undefined && c.to !== c.from)
  return {
    dest: 'sheetId' in l.dest ? { kind: 'sheet', sheetId: l.dest.sheetId } : { kind: 'new', name: l.dest.newSheetName },
    // A job that answers later stores its own size (up to 100,000): the form, which doesn't show it, keeps it
    // within the results per row it sends.
    maxItems: Math.min(l.maxItems, LIST_MAX_ITEMS), provider: l.provider,
    copy: plain.filter(c => c.value === undefined).map(c => c.from),
    fixed: plain.flatMap(c => (c.value !== undefined ? [{ to: c.to, value: c.value }] : [])),
    itemsPath: l.itemsPath ?? null,
    fields: l.fields ? l.fields.map(f => ({
      path: f.path, label: f.path.replace(/^\$\.?/, ''), enabled: true, columnName: f.columnName,
    })) : null,
    dedupePath: l.dedupePath,
    ...(renamed.length ? { copyAs: Object.fromEntries(renamed.map(c => [c.from, c.to])) } : {}),
    ...(l.keep ? { keep: true as const } : {}),
    ...(own.length ? { own } : {}),
    ...(l.dedupePath && l.dedupeAlso?.length ? { dedupeAlso: { path: l.dedupePath, also: l.dedupeAlso } } : {}),
  }
}

export function applyRecall(
  built: Partial<EnrichDraft>, r: EnrichRecalledChoices, column: string,
): Partial<EnrichDraft> {
  const bindings: Record<string, InputBinding> = {}
  for (const [name, b] of Object.entries(r.inputs)) {
    bindings[name] = 'column' in b ? { kind: 'column', column: b.column } : { kind: 'fixed', value: b.value }
  }
  return {
    ...built,
    columnName: column, continueColumn: column, rowsStatus: 'not_enriched',
    bindings, cleanDomains: r.cleanDomains, stopAtFirst: r.stopAtFirst, fresh: r.fresh,
    providerOrder: recallOrder(built.providerOrder ?? [], r), skipProviders: [...r.skipProviders],
    providers: r.providers ?? null, checkProviders: r.checkProviders ?? null,
    ...(r.email ? { emailChecks: { accept: r.email.accept, guess: r.email.guess, pattern: r.email.pattern } } : {}),
    outputs: recallOutputs(built.outputs ?? [], r),
    conditions: r.conditions.map(c => ({ column: c.column, op: c.op as Condition['op'], value: c.value })),
    runIf: r.runIf ?? '',
    maxCostPerRowUsd: r.maxCostPerRowUsd, spendLimitUsd: null,
    rateLimitRetries: r.rateLimitRetries ?? null,
    recall: null, list: recallList(built.list, r),
  }
}
