// The first value a JSONPath matches, for the paths jsonpath-literal.ts doesn't read (`*`, `..`, and what
// jsonpath-plus makes of a quoted key that isn't there). jsonpath-plus collects every match before it answers, and a
// path that repeats `..` reaches the same values again and again: `$..*..*..*..*` on a 600-byte reply nested 100
// deep ran the server out of memory. Every caller wants one value, so this walks the reply in jsonpath-plus's order
// and stops at the first match. A step that found nothing under a value isn't tried there again, so the work grows
// with the reply and the path, not with the ways through it; JSONPATH_MAX_VISITS stops what is still too much.
//
// jsonpath-plus still splits the path into its steps (toPathArray), and each step means what its _trace (10.4.0,
// eval off) makes of it, so a saved path keeps its meaning; tests/unit/jsonpath-first.test.ts compares the two.
// Where jsonpath-plus throws on a quoted key it can't read as a step ("@type", "(note)", "Phone #1"), it is that key.
import { JSONPath } from 'jsonpath-plus';
import { JSONPATH_MAX_VISITS } from './constants';

export const PATH_TOO_WIDE = 'this path looks through too much of the answer. Use fewer ".." steps, or write the '
  + 'keys on the way to the value.';

type Name = string | number | null;
// nothing: the values this step found nothing under, for a step that can reach a value more than once.
interface Step { loc: string | number; next: Step | null; nothing?: Set<unknown> }
// What a value found is given to; true stops the walk. up: a `^` step, read again from the value one level up.
interface Found { match: (value: unknown) => boolean; up: (rest: Step | null) => boolean }

const own = Object.prototype.hasOwnProperty;
const SLICE = /^(-?\d*):(-?\d*):?(\d*)$/u;
const isContainer = (v: unknown): boolean => v !== null && typeof v === 'object';

// Whether a value is of the type an `@string()` kind of step names; undefined: no such step.
function isOfType(loc: string, val: unknown): boolean | undefined {
  const type = /^@(\w+)\(\)$/.exec(loc)?.[1];
  switch (type) {
    case 'scalar': return !val || typeof val !== 'object';
    case 'boolean': case 'string': case 'undefined': case 'function': return typeof val === type;
    case 'integer': return Number.isFinite(val) && !((val as number) % 1);
    case 'number': return Number.isFinite(val);
    case 'nonFinite': return typeof val === 'number' && !Number.isFinite(val);
    case 'object': return isContainer(val);
    case 'array': return Array.isArray(val);
    case 'null': return val === null;
    default: return undefined;
  }
}

class Walk {
  private left: number;
  // hasUp: only a path with `^` needs each value's own Found, and is ten times as slow for it. scripted: the path has
  // a filter or a script, not only quoted keys that look like one.
  constructor(private readonly hasUp: boolean, private readonly scripted: boolean) {
    this.left = hasUp ? JSONPATH_MAX_VISITS / 10 : JSONPATH_MAX_VISITS;
  }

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
    if (typeof loc !== 'string') return false;
    if (loc === '*') return this.children(val, m => this.visit(next, val[m], m, true, mine));
    if (loc === '..') return this.under(step, val, name, mine);
    if (loc === '^') return found.up(next);
    if (loc === '~') return found.match(name);
    if (loc === '$') return this.visit(next, val, null, false, mine);
    if (SLICE.test(loc)) return this.slice(loc, next, val, name, mine);
    // Refused when a path is saved now; one saved before that fails its row, never evaluated.
    if (this.scripted && /^\??\(/.test(loc)) throw new Error('filters and scripts are not supported in a path.');
    const ofType = isOfType(loc, val);
    if (ofType !== undefined) return ofType && found.match(val);
    if (loc[0] === '`' && val && own.call(val, loc.slice(1))) {
      return this.visit(next, val[loc.slice(1)], loc.slice(1), true, mine);
    }
    if (loc.includes(',')) {
      if (step.nothing?.has(val)) return false;
      if (loc.split(',').some(part => this.visit({ loc: part, next }, val, name, false, mine))) return true;
      step.nothing?.add(val);
      return false;
    }
    return !literal && !!val && own.call(val, loc) && this.visit(next, val[loc], loc, true, mine);
  }

  // `..`: the rest of the path from the value itself, then from everything in it. A value with no list or object in
  // it isn't kept in nothing: it is reached through its parent, which is kept, and a few times from the steps before.
  private under(step: Step, val: any, name: Name, found: Found): boolean {
    if (step.nothing?.has(val)) return false;
    if (this.visit(step.next, val, name, false, found)) return true;
    let deeper = false;
    const matched = this.children(val, m => {
      if (typeof val[m] !== 'object') return false;
      deeper ||= val[m] !== null;
      return this.visit(step, val[m], m, false, found);
    });
    if (!matched && deeper) step.nothing?.add(val);
    return matched;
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

// The path's steps. Only a `..` or a list of names after another one can reach a value more than once. With `^`,
// what a step finds depends on the way there too, so nothing is kept.
function stepsOf(locs: string[], hasUp: boolean): Step | null {
  const repeats = locs.map(loc => loc === '..' || loc.includes(','));
  const first = repeats.indexOf(true);
  return locs.reduceRight<Step | null>((next, loc, i) =>
    ({ loc, next, ...(repeats[i] && i > first && !hasUp && { nothing: new Set() }) }), null);
}

// The path split as jsonpath-plus splits it. It takes a number after a # in a key for a mark of its own and loses the
// key, so each such # is meanwhile a character the path doesn't have.
function locsOf(path: string): string[] {
  if (!/#\d/.test(path)) return JSONPath.toPathArray(path) as string[];
  let code = 0xe000;
  while (path.includes(String.fromCharCode(code))) code++;
  const mark = String.fromCharCode(code);
  return (JSONPath.toPathArray(path.replace(/#(?=\d)/g, mark)) as string[]).map(loc => loc.split(mark).join('#'));
}

// Throws for a path that isn't text, a filter or script the walk comes to, and a walk past the limit.
export function firstMatch(payload: unknown, path: string): { matched: boolean; value: unknown } {
  const out = { matched: false, value: null as unknown };
  if (!payload) return out;
  const locs = locsOf(path);
  if (locs[0] === '$' && locs.length > 1) locs.shift();
  // A first step that names no part of the reply (its parent, its name, its type) finds nothing.
  if (locs[0] === '^' || locs[0] === '~' || isOfType(locs[0], payload) !== undefined) return out;
  const hasUp = locs.includes('^');
  const scripted = /\['?\??\(/.test(path.replace(/"(?:[^"\\]|\\.)*"/g, '""'));
  new Walk(hasUp, scripted).visit(stepsOf(locs, hasUp), payload, null, false, {
    match: value => { out.matched = true; out.value = value; return true; },
    up: () => false,
  });
  return out;
}
