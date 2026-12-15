// A waterfall's provider list (pure): the providers it may ask, and no others.
// `providers` is the list someone made (an agent's provider_order, the drawers'
// switched-on rows) or one an earlier start froze (reruns, auto-run, setups,
// a waterfall's saved steps). Without one, it is every provider the catalog
// lists now: what a column asked before lists existed, so an older column,
// setup or app tab asks exactly what it asked. Skips always come out. Each
// start stores the list it read (route.only, a waterfall step's choices), so
// a provider treg adds later joins only when someone adds it. Names are
// lowercased; a name the catalog no longer lists stays in the list (it simply
// can't be asked) and comes back if the catalog lists it again.
import type { EnrichTool } from './enrich-tool';

const lower = (s: string): string => s.toLowerCase();

// A list someone holds can't be kept to when the catalog gives no plan for the tool (no names to leave out):
// the start is refused, never run on every provider.
export function listWithoutPlan(
  tool: Pick<EnrichTool, 'kind' | 'providers'>, providers: readonly string[] | null | undefined,
): boolean {
  return tool.kind === 'waterfall' && !tool.providers && !!providers?.length;
}
export const NO_PLAN_FOR_LIST = "treg's catalog doesn't list this tool's providers right now, so its provider list "
  + "can't be kept to. Try again in a few minutes.";

// null: not a waterfall (one provider, nothing to list) or a plan the catalog didn't give.
export function providerListOf(
  tool: Pick<EnrichTool, 'kind' | 'providers'>, providers: readonly string[] | null | undefined,
  skip: readonly string[] = [],
): string[] | null {
  if (tool.kind !== 'waterfall' || !tool.providers) return null;
  const off = new Set(skip.map(lower));
  const base = providers ?? tool.providers.map(p => p.provider);
  return [...new Set(base.map(lower))].filter(p => !off.has(p));
}
