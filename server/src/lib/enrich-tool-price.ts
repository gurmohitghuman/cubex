// A catalog entry's price as Cubex reads it (pure; lib/enrich-tool.ts). A per-result tool's dial comes from its
// cost.reserve rule. A tool that answers later (async) and holds a price per unit times an input
// (cost.table [{value, times: "body.total_limit"}]) reads as per result too: what treg holds is the input times the
// unit price, settled later by what the job delivered, so the estimate and the limits count the hold. A price
// settled by the usage the provider reports (settle "usage", sync or async) is held at its most when that is more
// than its usd: the most of its fallback and its worst case, in the price's own units (credits), at usd's rate per
// unit. cloro's ChatGPT task: 5 credits for $0.002, held at 13 ("every add-on, state and 5 prompts"), so $0.0052;
// crawl4ai's batch extract: 6.25 for $0.00625, worst case 92.5, so $0.0925.
import type { ToolPrice, ToolReserve } from './enrich-tool';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const whole = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null);

// {"rows": {"param": "body.count", "default": {"value": 1}, "max": 3}}: the input by its name (count).
function reserveOf(r: unknown): ToolReserve | null {
  const rows = isObj(r) && isObj(r.rows) ? r.rows : null;
  const input = rows && str(rows.param)?.split('.').pop();
  if (!rows || !input) return null;
  return { input, default: whole(isObj(rows.default) ? rows.default.value : rows.default), max: whole(rows.max) };
}

// A body input's declared most (the catalog's input view).
function inputMost(ep: Json, name: string): number | null {
  const input = isObj(ep.input) && isObj(ep.input.body) ? ep.input.body[name] : null;
  return isObj(input) ? whole(input.max) ?? whole(input.maximum) : null;
}

// One table line "value units times body.<input>", priced per unit: usd_default for table_default units.
function perUnitOf(ep: Json, c: Json): ToolPrice | null {
  const table = Array.isArray(c.table) ? c.table.filter(isObj) : [];
  if (table.length !== 1) return null;
  const times = str(table[0].times);
  const value = numOrNull(table[0].value);
  const usdDefault = numOrNull(c.usd_default);
  const tableDefault = numOrNull(c.table_default);
  if (!times?.startsWith('body.') || !value || value <= 0 || usdDefault === null || !tableDefault) return null;
  const input = times.slice('body.'.length);
  if (!input || input.includes('.')) return null;
  const fallback = isObj(c.fallback) ? numOrNull(c.fallback.value) : null;
  const most = inputMost(ep, input) ?? (fallback ? whole(Math.floor(fallback / value)) : null);
  const display = isObj(c.display) ? str(c.display.unit) : null;
  return {
    type: 'per_result', unit: str(c.display_unit) ?? display ?? 'result',
    usd: Math.round((usdDefault / tableDefault) * value * 1e9) / 1e9, varies: c.varies === true,
    ...(str(c.note) ? { note: str(c.note) as string } : {}),
    overflowUsd: null, reserve: { input, default: null, max: most },
  };
}

// What treg holds for one call of a usage-settled price, when more than its usd (else undefined): rounded up to the
// micro-dollar, since a max per row a micro under treg's hold is turned down on every row.
function usageHoldOf(c: Json): number | undefined {
  if (c.settle !== 'usage') return undefined;
  const usd = numOrNull(c.usd);
  const value = numOrNull(c.value);
  if (!usd || usd <= 0 || !value || value <= 0) return undefined;
  const most = Math.max(isObj(c.fallback) ? numOrNull(c.fallback.value) ?? 0 : 0, numOrNull(c.worst_case) ?? 0);
  // The small step back keeps a float just over a whole micro (5200.000000000001) from rounding up a micro more.
  return most > value ? Math.ceil(most * (usd / value) * 1e6 - 1e-6) / 1e6 : undefined;
}

export function priceOf(ep: Json): ToolPrice {
  const c = isObj(ep.cost) ? ep.cost : {};
  const unit = ep.async ? perUnitOf(ep, c) : null;
  if (unit) return unit;
  const reserve = c.type === 'per_result' ? reserveOf(c.reserve) : null;
  const hold = usageHoldOf(c);
  return {
    type: str(c.type), unit: str(c.unit), usd: numOrNull(c.usd), varies: c.varies === true,
    ...(str(c.note) ? { note: str(c.note) as string } : {}),
    overflowUsd: numOrNull(ep.overflow_price_usd), ...(reserve ? { reserve } : {}), ...(hold ? { holdUsd: hold } : {}),
  };
}
