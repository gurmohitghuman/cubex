// The first value a JSONPath matches, for the paths jsonpath-literal.ts doesn't read (`*`, `..`, and what
// jsonpath-plus makes of a quoted key that isn't there). jsonpath-plus collects every match before it answers, and a
// path that repeats `..` matches the same values again and again: `$..*..*..*..*` on a 600-byte reply nested 100
// deep ran the server out of memory. Every caller wants one value, so this walks the reply in jsonpath-plus's order
// and stops at the first match, holding nothing; a walk that finds none stops at JSONPATH_MAX_VISITS.
//
// jsonpath-plus still splits the path into its steps (toPathArray), and each step means what its _trace (10.4.0,
// eval off) makes of it, so a saved path keeps its meaning; tests/unit/jsonpath-first.test.ts compares the two.
import { JSONPath } from 'jsonpath-plus';
import { JSONPATH_MAX_VISITS } from './constants';

export const PATH_TOO_WIDE = 'this path looks through too much of the answer. Use fewer ".." steps, or write the '
  + 'keys on the way to the value.';

type Name = string | number | null;
interface Step { loc: string | number; next: Step | null }
// What a value found is given to; true stops the walk. up: a `^` step, read again from the value one level up.
interface Found { match: (value: unknown) => boolean; up: (rest: Step | null) => boolean }

const own = Object.prototype.hasOwnProperty;
const SLICE = /^(-?\d*):(-?\d*):?(\d*)$/u;

// Whether a value is of the type an `@type()` step names.
function isOfType(type: string, val: unknown): boolean {
  switch (type) {
    case 'scalar': return !val || typeof val !== 'object';
    case 'boolean': case 'string': case 'undefined': case 'function': return typeof val === type;
    case 'integer': return Number.isFinite(val) && !((val as number) % 1);
    case 'number': return Number.isFinite(val);
    case 'nonFinite': return typeof val === 'number' && !Number.isFinite(val);
    case 'object': return !!val && typeof val === 'object';
    case 'array': return Array.isArray(val);
    case 'null': return val === null;
    default: throw new TypeError(`Unknown value type ${type}`);
  }
}

class Walk {
  private left = JSONPATH_MAX_VISITS;
  // Only a path with `^` needs each value's own Found.
  constructor(private readonly hasUp: boolean) {}

  private spend(n: number): void {
    this.left -= n;
    if (this.left < 0) throw new Error(PATH_TOO_WIDE);
  }

  // Calls f with each child's name, in order, until one stops the walk.
  private children(val: unknown, f: (name: string | number) => boolean): boolean {
    if (!val || typeof val !== 'object') return false;
    if (Array.isArray(val)) {
      this.spend(val.length);
      for (let i = 0; i < val.length; i++) if (f(i)) return true;
      return false;
    }
    const keys = Object.keys(val);
    this.spend(keys.length);
    for (const key of keys) if (f(key)) return true;
    return false;
  }

  // literal: the step before was a plain name or `*`, so a key spelled like a step is read as a key.
  visit(step: Step | null, val: any, name: Name, literal: boolean, found: Found): boolean {
    this.spend(1);
    if (!step) return found.match(val);
    const { loc, next } = step;
    const mine: Found = this.hasUp
      ? { match: found.match, up: rest => this.visit(rest, val, name, false, found) } : found;
    if ((typeof loc !== 'string' || literal) && val && own.call(val, loc)) {
      return this.visit(next, val[loc], loc, false, mine);
    }
    if (loc === '*') return this.children(val, m => this.visit(next, val[m], m, true, mine));
    if (loc === '..') {
      return this.visit(next, val, name, false, mine)
        || this.children(val, m => typeof val[m] === 'object' && this.visit(step, val[m], m, false, mine));
    }
    if (loc === '^') return found.up(next);
    if (loc === '~') return found.match(name);
    if (loc === '$') return this.visit(next, val, null, false, mine);
    const text = loc as string;
    if (SLICE.test(text)) return this.slice(text, next, val, name, mine);
    if (text.startsWith('?(') || text[0] === '(') throw new Error('Filters and scripts are not supported in a path.');
    if (text[0] === '@') return isOfType(text.slice(1, -2), val) && found.match(val);
    if (text[0] === '`' && val && own.call(val, text.slice(1))) {
      return this.visit(next, val[text.slice(1)], text.slice(1), true, mine);
    }
    if (text.includes(',')) {
      return text.split(',').some(part => this.visit({ loc: part, next }, val, name, false, mine));
    }
    return !literal && !!val && own.call(val, text) && this.visit(next, val[text], text, true, mine);
  }

  // `[start:end:step]`, negative numbers counting from the end.
  private slice(text: string, next: Step | null, val: unknown, name: Name, found: Found): boolean {
    if (!Array.isArray(val)) return false;
    const [from, to, by] = text.split(':').map(part => Number.parseInt(part, 10) || 0);
    const at = (n: number) => (n < 0 ? Math.max(0, n + val.length) : Math.min(val.length, n));
    const end = at(to || val.length);
    for (let i = at(from); i < end; i += by || 1) {
      if (this.visit({ loc: i, next }, val, name, false, found)) return true;
    }
    return false;
  }
}

// Throws for a path jsonpath-plus can't split, a filter or script step reached, and a walk past the limit.
export function firstMatch(payload: unknown, path: string): { matched: boolean; value: unknown } {
  if (!payload) return { matched: false, value: null };
  const locs = JSONPath.toPathArray(path) as string[];
  if (locs[0] === '$' && locs.length > 1) locs.shift();
  // A first step that names no part of the reply (its parent, its name, its type) finds nothing: jsonpath-plus
  // throws on its own answer there. A type it doesn't know still throws.
  const first = locs[0] ?? '';
  if (first === '^' || first === '~' || (first[0] === '@' && isOfType(first.slice(1, -2), payload))) {
    return { matched: false, value: null };
  }
  const steps = locs.reduceRight<Step | null>((next, loc) => ({ loc, next }), null);
  const out = { matched: false, value: null as unknown };
  new Walk(locs.includes('^')).visit(steps, payload, null, false, {
    match: value => { out.matched = true; out.value = value; return true; },
    up: () => false,
  });
  return out;
}
