// A waterfall (treg.<job>) whose provider starts a job that answers later: treg answers 202 with
// `_treg.outcome: "pending"`, the job's hold and no charge yet, and stops the waterfall there (pure). Cubex can't
// follow a job a waterfall started, so the row fails in plain words: nothing is stored or reused, and no other
// provider is asked after it. treg settles that job on its own when it ends.
type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

export const ROUTED_PENDING = "The provider treg picked answers later, which a waterfall can't wait for; treg may "
  + 'still charge it. Use its own tool.';

export function routedPending(status: number | null, body: unknown): boolean {
  const t = isObj(body) && isObj(body._treg) ? body._treg : null;
  return status === 202 && !!t && t.outcome === 'pending';
}
