// treg tools that answer later (async), as Cubex runs them (pure). treg's catalog gives such a tool an `async`
// block: where the start's answer names the job (id_from), the free tool to ask for its status and the status
// words, and where the results are (a field of the status answer, or a free tool to fetch them). Cubex runs a tool
// only when all of that is there and asked through treg (a poll by catalog tool, never a link the answer names).
// Some status tools answer an error while the job is still going (apollo's phone check: 404 with error_code
// result_pending): the block's pending_response says so, and such an answer reads as progress, never as an error.
import {
  ENRICH_ASYNC_DEFAULT_MAX_AGE_S, ENRICH_ASYNC_MAX_AGE_CAP_S, ENRICH_ASYNC_MAX_CHECK_MS, ENRICH_ASYNC_MIN_CHECK_MS,
  TREG_TOOL_ID_PATTERN,
} from './constants';

export type AsyncParamIn = 'pathParams' | 'queryParams' | 'body';
export interface AsyncParam { in: AsyncParamIn; name: string }
export interface AsyncSpec {
  idFrom: string;
  poll: { toolId: string; param: AsyncParam };
  status: { path: string; progress: string[]; success: string[]; failure: string[]; billedFailure: string[] };
  result: { path: string } | { fetch: { toolId: string; param: AsyncParam; valueFrom: string } };
  intervalS: number | null;
  maxAgeS: number;
  // A status answer that means "still going" though it isn't a success: its HTTP status and a field's value.
  pending: { status: number; path: string; equals: string } | null;
}
export type JobState = 'progress' | 'success' | 'billed_failure' | 'failure' | 'unknown';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const words = (v: unknown): string[] => (Array.isArray(v) ? v.filter((w): w is string => typeof w === 'string') : []);
const DOTTED = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/;
const PARAM_IN = new Set<AsyncParamIn>(['pathParams', 'queryParams', 'body']);
const toolId = (v: unknown): string | null => {
  const id = str(v);
  return id && TREG_TOOL_ID_PATTERN.test(id) ? id : null;
};

function paramOf(v: unknown): AsyncParam | null {
  if (!isObj(v)) return null;
  const where = str(v.in) as AsyncParamIn | null;
  const name = str(v.name);
  return where && PARAM_IN.has(where) && name && DOTTED.test(name) && !name.includes('.') ? { in: where, name } : null;
}

// pending_response {status, path, equals}: null when there is none, 'unreadable' for a shape Cubex can't follow.
function pendingOf(v: unknown): AsyncSpec['pending'] | 'unreadable' {
  if (v === undefined || v === null) return null;
  if (!isObj(v)) return 'unreadable';
  const status = typeof v.status === 'number' && Number.isInteger(v.status) && v.status >= 100 && v.status <= 599
    ? v.status : null;
  const path = str(v.path);
  const equals = typeof v.equals === 'string' || typeof v.equals === 'number' || typeof v.equals === 'boolean'
    ? String(v.equals) : null;
  return status !== null && path && DOTTED.test(path) && equals ? { status, path, equals } : 'unreadable';
}

// Whether a status answer is the tool's "still going" answer (its body, or treg's error detail around it).
export function isPendingAnswer(spec: AsyncSpec, status: number | null, body: unknown): boolean {
  const p = spec.pending;
  if (!p || status !== p.status) return false;
  const at = (b: unknown) => readDotted(b, p.path);
  const value = at(body) ?? (isObj(body) ? at(body.detail) : undefined);
  return (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    && String(value) === p.equals;
}

// The catalog's async block as a spec, or why Cubex can't run it.
export function readAsyncSpec(desc: unknown): { spec: AsyncSpec } | { why: string } {
  if (!isObj(desc)) return { why: 'no job description' };
  const idFrom = str(desc.id_from);
  if (!idFrom || !DOTTED.test(idFrom)) return { why: 'no job id to follow' };
  const poll = isObj(desc.poll) ? desc.poll : null;
  const pollTool = poll ? toolId(poll.endpoint) : null;
  const pollParam = poll ? paramOf(poll.param) : null;
  if (!pollTool || !pollParam) return { why: 'its status is read from a link, not a treg tool' };
  const st = isObj(desc.status) ? desc.status : null;
  const path = st ? str(st.path) : null;
  if (!st || !path || !DOTTED.test(path) || words(st.success).length === 0) return { why: 'no status words' };
  const res = isObj(desc.result) ? desc.result : null;
  let result: AsyncSpec['result'] | null = null;
  const at = res ? str(res.path) : null;
  if (at && DOTTED.test(at)) result = { path: at };
  const fetch = res ? toolId(res.fetch) : null;
  const fp = res && isObj(res.fetch_param) ? res.fetch_param : null;
  const fetchParam = paramOf(fp);
  const valueFrom = fp ? str(fp.value_from) ?? idFrom : idFrom;
  if (!result && fetch && fetchParam && DOTTED.test(valueFrom)) {
    result = { fetch: { toolId: fetch, param: fetchParam, valueFrom } };
  }
  if (!result) return { why: 'no results to read' };
  const pending = pendingOf(desc.pending_response);
  if (pending === 'unreadable') return { why: 'its "still going" answer can\'t be read' };
  const interval = typeof desc.interval === 'number' && desc.interval > 0 ? desc.interval : null;
  const age = typeof desc.max_age === 'number' && desc.max_age > 0 ? desc.max_age : ENRICH_ASYNC_DEFAULT_MAX_AGE_S;
  return {
    spec: {
      idFrom, poll: { toolId: pollTool, param: pollParam },
      status: {
        path, progress: words(st.progress), success: words(st.success), failure: words(st.failure),
        billedFailure: words(st.billed_failure),
      },
      result, intervalS: interval, maxAgeS: Math.min(age, ENRICH_ASYNC_MAX_AGE_CAP_S), pending,
    },
  };
}

// Why a catalog endpoint marked async can't run in a sheet, or null when it can (its kind and body are checked by
// lib/enrich-tool.ts hiddenReason like any tool's).
export function asyncHiddenReason(ep: Json): string | null {
  if (!ep.async) return null;
  const read = readAsyncSpec(ep.async);
  return 'why' in read ? `answers later (async): ${read.why}` : null;
}

// A dotted path's value ("a.b.0.c": array positions as numbers).
export function readDotted(body: unknown, path: string): unknown {
  let at: unknown = body;
  for (const key of path.split('.')) {
    if (Array.isArray(at) && /^\d+$/.test(key)) at = at[Number(key)];
    else if (isObj(at)) at = at[key];
    else return undefined;
  }
  return at;
}

// The job's state from a status answer (case and spaces ignored; an unknown word waits, as progress does).
export function jobStateOf(spec: AsyncSpec, body: unknown): { state: JobState; word: string | null } {
  const raw = readDotted(body, spec.status.path);
  const word = typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : null;
  if (word === null) return { state: 'unknown', word: null };
  const w = word.trim().toLowerCase();
  const has = (list: string[]) => list.some(x => x.trim().toLowerCase() === w);
  if (has(spec.status.success)) return { state: 'success', word };
  if (has(spec.status.billedFailure)) return { state: 'billed_failure', word };
  if (has(spec.status.failure)) return { state: 'failure', word };
  return { state: has(spec.status.progress) ? 'progress' : 'unknown', word };
}

// The job id from the start's answer (a string or a whole number), or null.
export function jobIdOf(spec: AsyncSpec, body: unknown): string | null {
  const v = readDotted(body, spec.idFrom);
  if (typeof v === 'number' && Number.isSafeInteger(v)) return String(v);
  return typeof v === 'string' && v.trim() && v.length <= 200 ? v.trim() : null;
}

// How long to wait before the next status check: the tool's interval, held in Cubex's range.
export function checkEveryMs(spec: AsyncSpec): number {
  const ms = (spec.intervalS ?? 60) * 1000;
  return Math.min(Math.max(ms, ENRICH_ASYNC_MIN_CHECK_MS), ENRICH_ASYNC_MAX_CHECK_MS);
}

// A free tool's request with one value at its param (path params go as query params of the same name, as treg
// lays them out), plus fixed query values.
export function asyncRequest(
  tool: { toolId: string; method: string }, param: AsyncParam, value: string, extra: Record<string, string> = {},
): { method: string; path: string; query: string; body: string | null } {
  const method = tool.method.toUpperCase();
  const jsonBody = !['GET', 'HEAD', 'DELETE'].includes(method);
  const q = new URLSearchParams();
  const body: Record<string, unknown> = {};
  if (param.in === 'body' && jsonBody) body[param.name] = value;
  else q.set(param.name, value);
  for (const [k, v] of Object.entries(extra)) q.set(k, v);
  return {
    method, path: `/call/${encodeURIComponent(tool.toolId)}`, query: q.toString(),
    body: jsonBody ? JSON.stringify(body) : null,
  };
}

// A signed link (a file host's query signature or token) kept in an answer would let anyone holding the stored
// answer read the file: kept without its query.
const SIGNED = /(signature|token|sig|expires|credential)=/i;
export function withoutSignedLinks(value: unknown, depth = 0): unknown {
  if (depth > 20) return null;
  if (typeof value === 'string') {
    if (!/^https?:\/\//i.test(value) || !value.includes('?') || !SIGNED.test(value)) return value;
    return value.slice(0, value.indexOf('?'));
  }
  if (Array.isArray(value)) return value.map(v => withoutSignedLinks(v, depth + 1));
  if (isObj(value)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutSignedLinks(v, depth + 1)]));
  }
  return value;
}
