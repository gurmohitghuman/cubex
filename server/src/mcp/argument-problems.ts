// A tool call with very many wrong values, refused before the SDK checks its arguments. The schema library makes an
// error object for everything that doesn't fit, one for each form of a value that can take several, and keeps them
// all: one 2 MB request of wrong values grew the server by up to 2.8 GB. So big arguments are checked here first,
// piece by piece: a piece small enough to make few errors is given to the library itself, a bigger one is taken
// apart, and only the count and the first few problems are kept. Past MAX_ARGUMENT_ERRORS the call is refused with
// those (error-answers.ts); any other goes on to the SDK as before.
import type { z } from 'zod';
import { MAX_ARGUMENT_ERRORS, SHOWN_ARGUMENT_PROBLEMS } from '../lib/api-v1-constants';

type Path = Array<string | number>;
export interface Problem { schema: z.ZodType; value: unknown; path: Path }

// The parts of a schema this reads (zod 4's own definition of each type).
interface Def {
  type: string; checks?: unknown[]; innerType?: Schema; out?: Schema; element?: Schema; valueType?: Schema;
  shape?: Record<string, Schema>; options?: Schema[]; discriminator?: string;
}
type Schema = z.ZodType & { _zod: { def: Def } };

// A value with fewer list items and fields in it than this is small: checked whole.
const SMALL = 200;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function isSmall(value: unknown): boolean {
  const stack = [value];
  let seen = 0;
  while (stack.length) {
    const v = stack.pop();
    if (v === null || typeof v !== 'object') continue;
    const children = Array.isArray(v) ? v : Object.values(v);
    seen += children.length;
    if (seen >= SMALL) return false;
    for (const child of children) if (child !== null && typeof child === 'object') stack.push(child);
  }
  return true;
}

class Count {
  n = 0;
  first: Problem[] = [];
  get full(): boolean { return this.n > MAX_ARGUMENT_ERRORS; }
  add(errors: number, problems: Problem[]): void {
    this.n += errors;
    this.first.push(...problems.slice(0, SHOWN_ARGUMENT_PROBLEMS - this.first.length));
  }
}

// The errors the library made, those of every form of a value included.
type Issue = { errors?: Issue[][] };
const errorsIn = (issues: Issue[]): number =>
  issues.reduce((n, issue) => n + 1 + (issue.errors ?? []).reduce((m, form) => m + errorsIn(form), 0), 0);

function whole(schema: Schema, value: unknown, path: Path, count: Count): void {
  const parsed = schema.safeParse(value);
  if (!parsed.success) count.add(errorsIn(parsed.error.issues as Issue[]), [{ schema, value, path }]);
}

function each(schema: Schema, of: Record<string | number, any>, keys: Iterable<string | number>, path: Path,
  count: Count): void {
  const anyText = schema._zod.def.type === 'string' && !schema._zod.def.checks?.length;
  for (const key of keys) {
    if (anyText && typeof of[key] === 'string') continue;
    walk(schema, of[key], [...path, key], count);
    if (count.full) return;
  }
}

// A big value's own errors (a list too long, fields it doesn't take) are one or two, whatever it holds: not counted.
function walk(schema: Schema, value: unknown, path: Path, count: Count): void {
  if (isSmall(value)) return whole(schema, value, path, count);
  const def = schema._zod.def;
  // Optional and the like; a preprocess (tool-helpers.ts lenientInt) changes only plain values.
  const inner = def.innerType ?? (def.type === 'pipe' ? def.out : undefined);
  if (inner) return walk(inner, value, path, count);
  if (def.type === 'array' && Array.isArray(value)) return each(def.element!, value, value.keys(), path, count);
  if (def.type === 'record' && isObject(value)) {
    // The library leaves a key named __proto__ out, unchecked.
    return each(def.valueType!, value, Object.keys(value).filter(k => k !== '__proto__'), path, count);
  }
  if (def.type === 'object' && isObject(value)) {
    for (const [key, field] of Object.entries(def.shape!)) {
      walk(field, value[key], [...path, key], count);
      if (count.full) return;
    }
    return;
  }
  if (def.type === 'union') return anyForm(schema, value, path, count);
  whole(schema, value, path, count);
}

// A big value that can take several forms fits when one takes it. When none does, the library keeps the errors of
// every form; where a field names the form, those of the named one, or one error for a name no form has. A form is
// given the whole value only when nothing in it was wrong: its errors are what must not be made.
function anyForm(schema: Schema, value: unknown, path: Path, count: Count): void {
  const { options = [], discriminator: by } = schema._zod.def;
  const named = by && isObject(value)
    ? options.filter(o => o._zod.def.shape?.[by]?.safeParse(value[by]).success) : [];
  if (by && isObject(value) && !named.length) return count.add(1, [{ schema, value, path }]);
  let errors = 1;
  let first: Problem[] = [{ schema, value, path }];
  for (const option of named.length ? named : options) {
    const form = new Count();
    walk(option, value, path, form);
    if (!form.n && option.safeParse(value).success) return;
    errors += form.n;
    if (form.full) first = form.first;
  }
  count.add(errors, first);
}

// The first problems of arguments with too many of them; null when there are few enough for the SDK to list.
export function tooManyProblems(schema: z.ZodType, args: unknown): Problem[] | null {
  if (isSmall(args)) return null;
  const count = new Count();
  walk(schema as Schema, args, [], count);
  return count.full ? count.first : null;
}
