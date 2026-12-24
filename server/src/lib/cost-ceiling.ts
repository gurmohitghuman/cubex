// The cost ceiling a run or a setup is held to (pure). max_cost_usd is the
// most it spends: a start whose estimate's high end is above it still starts,
// and pauses where the ceiling runs out (since 2026-12-15; it used to be
// refused). For an AI run the ceiling is its hard spend limit
// (lib/ai-spend-limit.ts), which starts a row only while that row's most still
// fits; a setup's and a column run's steps each start with what is left of it
// (services/setup-ceiling.ts). A start is refused (fail 'over_ceiling', REST
// 409, nothing made) only when the ceiling can't hold one row of what runs
// first (minStartUsd), or when something has no known price unless
// allow_unpriced is true (without max_cost_usd, allow_unpriced does nothing).
// An estimate reports both: over_ceiling and ceiling_problem for a refusal,
// ceiling_note when the run may pause before its last rows.
import { RUN_SPEND_LIMIT_MAX_USD } from './constants';

// A column run's, a setup's and a schedule's estimates carry four decimals (an AI run's own estimate keeps two
// significant figures, rounded the same way: lib/ai-cost.ts). A high end is the most a run may spend and becomes
// the spend limits of the steps that make it up, so it rounds up: to the nearest, six calls at $0.00014 ($0.00084)
// showed $0.0008, and that step stopped one row short of its estimate (a paid check, 2026-12-02). A low end may
// round to the nearest. One row's most rounds up to the micro-dollar (the room a spend limit keeps).
export const roundUsd = (usd: number): number => Math.round(usd * 1e4) / 1e4;
export const roundUsdUp = (usd: number): number => (Math.ceil(usd * 1e4 - 1e-6) || 0) / 1e4; // || 0: never -0
export const microUsdUp = (usd: number): number => (Math.ceil(usd * 1e6 - 1e-6) || 0) / 1e6;

// Dollars for people: cents from a cent up, two significant figures below
// ($0.00042), never a real amount rounded away to $0.00.
export const money = (usd: number): string =>
  `$${usd >= 0.01 || usd <= 0 ? usd.toFixed(2) : usd.toLocaleString('en-US', { maximumSignificantDigits: 2 })}`;

// Rounded up, for an amount to raise a limit to: cents from $1 up, two
// significant figures below ($0.011, never a crude $0.02 for $0.0104).
function roundUp(usd: number): { value: number; digits: number } {
  if (usd >= 1) return { value: Math.ceil(usd * 100 - 1e-9) / 100, digits: 2 };
  const step = 10 ** (Math.floor(Math.log10(usd)) - 1);
  const digits = Math.max(2, -Math.floor(Math.log10(step) + 1e-9));
  return { value: Number((Math.ceil(usd / step - 1e-9) * step).toFixed(digits)), digits };
}
// The amount moneyUp prints, as a number.
export const usdUp = (usd: number): number => (usd <= 0 ? usd : roundUp(usd).value);
export const moneyUp = (usd: number): string => {
  if (usd <= 0) return money(usd);
  const { value, digits } = roundUp(usd);
  // Trailing zeros past the cents go ($0.0000010 is $0.000001).
  const [whole, frac] = value.toFixed(digits).split('.');
  return `$${whole}.${frac.replace(/0+$/, '').padEnd(2, '0')}`;
};

// Compared in micro-dollars, so a ceiling and an estimate that print alike are alike.
export const micro = (usd: number): number => Math.round(usd * 1e6);

export interface CeilingArgs { maxCostUsd: number | null; allowUnpriced: boolean }
export interface CeilingNames { max: string; allow: string }
const SNAKE: CeilingNames = { max: 'max_cost_usd', allow: 'allow_unpriced' };
export const CAMEL: CeilingNames = { max: 'maxCostUsd', allow: 'allowUnpriced' };

// A dollar limit as sent (max_cost_usd, spend_limit_usd): null when absent.
export function usdLimitOf(raw: unknown, name: string): { value: number | null } | { error: string } {
  if (raw === undefined || raw === null) return { value: null };
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0 || raw > RUN_SPEND_LIMIT_MAX_USD) {
    return { error: `${name} must be a dollar amount more than $0 and at most `
      + `$${RUN_SPEND_LIMIT_MAX_USD.toLocaleString('en-US')}.` };
  }
  return { value: raw };
}

// true/false, or the text "true"/"false" (an MCP client with a stale tool list).
function flagOf(raw: unknown, name: string): { value: boolean } | { error: string } {
  if (raw === undefined || raw === null) return { value: false };
  if (raw === true || raw === 'true') return { value: true };
  if (raw === false || raw === 'false') return { value: false };
  return { error: `${name} must be true or false.` };
}

export function ceilingArgsOf(maxRaw: unknown, allowRaw: unknown, names: CeilingNames = SNAKE)
  : CeilingArgs | { error: string } {
  const max = usdLimitOf(maxRaw, names.max);
  if ('error' in max) return max;
  const allow = flagOf(allowRaw, names.allow);
  if ('error' in allow) return allow;
  return { maxCostUsd: max.value, allowUnpriced: allow.value };
}

const listOf = (names: string[]): string => {
  const quoted = names.map(n => `"${n}"`);
  return quoted.length > 1 ? `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}` : quoted[0];
};

// What the ceiling reads from an estimate. highUsd: its high end, summed over
// what has a price; unpriced: what costs something with no known price (an AI
// model, a step, web search); rowMostUsd: the room an AI run's spend limit
// keeps for one row at its most (summed over a setup's AI steps, rowMostSteps
// of them); minStartUsd: the least the ceiling must hold for what runs first to
// start (0 or absent: nothing asked): one row of each of the minStartShared steps
// that start first (services/setup-ceiling.ts minStartOf).
export interface CeilingFigures {
  highUsd: number; unpriced: string[]; rowMostUsd?: number; rowMostSteps?: number; minStartUsd?: number;
  minStartShared?: number;
}

// Whether the run could reach the ceiling before its last rows (it starts, and pauses there).
export const mayPassCeiling = (e: CeilingFigures, c: CeilingArgs): boolean =>
  c.maxCostUsd !== null && micro(e.highUsd) + micro(e.rowMostUsd ?? 0) > micro(c.maxCostUsd);

// Why a start must not go ahead under the ceiling, or null.
export function ceilingProblem(e: CeilingFigures, c: CeilingArgs, names: CeilingNames = SNAKE): string | null {
  if (c.maxCostUsd === null) return null;
  const parts: string[] = [];
  const least = e.minStartUsd ?? 0;
  if (micro(least) > micro(c.maxCostUsd)) {
    const need = moneyUp(least);
    const shared = e.minStartShared ?? 1;
    parts.push(shared > 1
      ? `The ${shared} columns it runs first need room for one row each, up to ${need} together, more than the `
        + `${money(c.maxCostUsd)} ceiling (${names.max}), so they couldn't all start. Raise ${names.max} to at least `
        + `${need}.`
      : `One row could cost up to ${need}, more than the ${money(c.maxCostUsd)} ceiling (${names.max}), so `
        + `nothing could run. Raise ${names.max} to at least ${need}.`);
  }
  if (e.unpriced.length > 0 && !c.allowUnpriced) {
    parts.push(`No price is known for ${listOf(e.unpriced)}, so Cubex can't tell whether it stays within the `
      + `${money(c.maxCostUsd)} ceiling. Pass ${names.allow}: true to start it anyway.`);
  }
  return parts.length ? parts.join(' ') : null;
}

// What the estimate says when the run may pause at the ceiling, or null.
export function ceilingNote(e: CeilingFigures, c: CeilingArgs, names: CeilingNames = SNAKE): string | null {
  // Let in by allow_unpriced: no figure to compare, so it may always pause there.
  if (c.maxCostUsd !== null && c.allowUnpriced && e.unpriced.length > 0) {
    // Alone, the ceiling is its limit; beside others it gets a part (services/setup-ceiling.ts openGate).
    const priced = micro(e.highUsd) > 0;
    const late = priced ? ', or not start if the priced ones use the ceiling up' : '';
    const part = priced || e.unpriced.length > 1 ? 'what is left for it of ' : '';
    return `No price is known for ${listOf(e.unpriced)}, so it may pause before its last rows${late}: it stops once `
      + `what was billed reaches ${part}the ${money(c.maxCostUsd)} ceiling (${names.max}), and can pass that by what `
      + 'the rows out at that moment cost.';
  }
  if (!mayPassCeiling(e, c)) return null;
  return `It could cost up to ${moneyUp(e.highUsd + (e.rowMostUsd ?? 0))}, more than the ${money(c.maxCostUsd!)} `
    + `ceiling (${names.max}): it starts, and pauses where the ceiling runs out. Most runs cost less than their `
    + 'high end.';
}

// What an estimate answer adds once a ceiling is given (nothing without one): over_ceiling and ceiling_problem
// when a start would be refused, ceiling_note when it would start but may pause before its last rows (never beside a
// refusal: an estimate that said both read as a contradiction to agents in the tool-pick check, 2026-12-16).
export function ceilingView(e: CeilingFigures, c: CeilingArgs, names: CeilingNames = SNAKE)
  : { max_cost_usd?: number; over_ceiling?: boolean; ceiling_problem?: string | null; ceiling_note?: string | null } {
  if (c.maxCostUsd === null) return {};
  const problem = ceilingProblem(e, c, names);
  return {
    max_cost_usd: c.maxCostUsd, over_ceiling: problem !== null, ceiling_problem: problem,
    ceiling_note: problem ? null : ceilingNote(e, c, names),
  };
}
