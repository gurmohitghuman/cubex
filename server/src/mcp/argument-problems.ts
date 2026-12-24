// A tool call with very many wrong values, refused before the SDK checks its arguments. The schema library makes an
// error object for every wrong list item and every wrong value of an object, and keeps them all: one 2 MB request
// of numbers where a tool takes text grew the server by up to 2.8 GB. So this counts what doesn't fit, a value at a
// time and keeping only the first few, and stops past MAX_ARGUMENT_PROBLEMS. A call with fewer goes on to the SDK
// as before (error-answers.ts), so nothing a tool takes is refused here.
import type { z } from 'zod';
import { MAX_ARGUMENT_PROBLEMS, SHOWN_ARGUMENT_PROBLEMS } from '../lib/api-v1-constants';

type Path = Array<string | number>;
export interface Problem { schema: z.ZodType; value: unknown; path: Path }

// The parts of a schema this reads (zod 4's own definition of each type).
interface Def {
  type: string; checks?: unknown[]; innerType?: Schema; in?: Schema; out?: Schema; element?: Schema;
  valueType?: Schema; shape?: Record<string, Schema>; options?: Schema[]; discriminator?: string;
}
type Schema = z.ZodType & { _zod: { def: Def } };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

class Count {
  n = 0;
  first: Problem[] = [];
  get full(): boolean { return this.n > MAX_ARGUMENT_PROBLEMS; }
  add(schema: Schema, value: unknown, path: Path): void {
    this.n++;
    if (this.first.length < SHOWN_ARGUMENT_PROBLEMS) this.first.push({ schema, value, path });
  }
}

// Whether a value checked whole fits: a plain one, or a list or object where the schema takes none.
function fits(schema: Schema, value: unknown): boolean {
  const { type, checks } = schema._zod.def;
  return type === 'unknown' || (type === 'string' && typeof value === 'string' && !checks?.length)
    || schema.safeParse(value).success;
}
const isPlain = (v: unknown): boolean => v === null || typeof v !== 'object';

function each(schema: Schema, of: Record<string | number, any>, keys: Iterable<string | number>, path: Path,
  count: Count): void {
  for (const key of keys) {
    if (isPlain(of[key]) && fits(schema, of[key])) continue;
    walk(schema, of[key], [...path, key], count);
    if (count.full) return;
  }
}

function walk(schema: Schema, value: unknown, path: Path, count: Count): void {
  const def = schema._zod.def;
  if (isPlain(value)) return fits(schema, value) ? undefined : count.add(schema, value, path);
  // Optional and the like; a preprocess (tool-helpers.ts lenientInt) changes only plain values.
  const inner = def.innerType ?? (def.type === 'pipe' ? def.out : undefined);
  if (inner) return walk(inner, value, path, count);
  if (def.type === 'array' && Array.isArray(value)) return each(def.element!, value, value.keys(), path, count);
  if (def.type === 'record' && isObject(value)) return each(def.valueType!, value, Object.keys(value), path, count);
  if (def.type === 'object' && isObject(value)) {
    for (const [key, field] of Object.entries(def.shape!)) {
      walk(field, value[key], [...path, key], count);
      if (count.full) return;
    }
    return;
  }
  if (def.type === 'union') return union(schema, value as object, path, count);
  if (!fits(schema, value)) count.add(schema, value, path);
}

// The first form that takes the value ends it, and what the forms before it refused no longer counts. When none
// does, every form's errors are kept, so they all count; the whole value is what is shown.
function union(schema: Schema, value: object, path: Path, count: Count): void {
  const { options = [], discriminator: by } = schema._zod.def;
  const named = by && isObject(value)
    ? options.filter(o => o._zod.def.shape?.[by]?.safeParse(value[by]).success) : [];
  const before = count.n, shown = [...count.first];
  for (const option of named.length ? named : options) {
    const at = count.n;
    walk(option, value, path, count);
    if (count.full) return;
    if (count.n === at && option.safeParse(value).success) {
      count.n = before;
      count.first = shown;
      return;
    }
  }
  count.first = shown;
  if (count.n > before) count.n--;
  count.add(schema, value, path);
}

// The first problems of arguments with too many of them; null when there are few enough for the SDK to list.
export function tooManyProblems(schema: z.ZodType, args: unknown): Problem[] | null {
  const count = new Count();
  walk(schema as Schema, args ?? {}, [], count);
  return count.full ? count.first : null;
}
