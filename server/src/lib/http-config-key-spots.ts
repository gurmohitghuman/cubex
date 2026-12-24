// Over 200 lines: every kind of place a key can be in, read by the same few rules.
// Where the keys are in an HTTP API column's setup, for the AI helper that may not read them (http-config-keys.ts).
// Names and formats are the pasted cURL command's (curl/key-rules.ts), but this errs the other way: there a finding
// is something the person must act on, here a hidden text comes back as it was, so whatever sits where a key goes is
// one, "my-secret-…" and text next to a {{reference}} included, unless it is plainly a sample (YOUR_API_KEY, <…>).
// What it can't know: a key with no telling name or format, such as an opaque code in the middle of an address.
import { TOKEN_RE, isKeyHeader, keyParamStrength, looksLikeKey } from './curl/key-rules';

export type Span = [start: number, end: number];
// Whether a /name is a column or a saved key ({{name}} always reads as one).
export type IsRef = (name: string) => boolean;
// heldKey: whether this name held a key before in this form, and value is one now (http-config-key-memory.ts holds).
// It is asked about every name with a value, since it learns from them.
export interface Reads { isRef: IsRef; heldKey?: (name: string, value: string) => boolean }

const SLASH_REF = /^\/([a-zA-Z0-9_-]+)$/;
const REFS = /\{\{[^{}]+\}\}/g;
const KEY_WORD = '(?:key|token|secret|password|sid)';
// What docs put where a key goes. Never one with a digit, nor "my-secret": people's own keys look like that.
const SAMPLE = new RegExp(`^(?:<[^<>\\d]{1,80}>|[[{][a-z _-]*${KEY_WORD}[\\]}]|your[a-z _-]*${KEY_WORD}(?:[ _-]?here)?`
  + `|[a-z _-]*${KEY_WORD}[ _-]here|bearer|basic|x{3,}|\\*{3,}|\\.{3,}|\\u2022{3,}|\\u2026)$`, 'i');
// The word before the key in an Authorization header; "Bearer x" and "Basic x" are keys in any header.
const SCHEME = /^\s*[A-Za-z][A-Za-z-]{0,30}\s+(?=\S)/;
const BEARER = /^\s*(?:bearer|basic)\s+(?=\S)/i;
// And in a header that held a key: the model may have to take the word out.
const WORD = /^\s*(?:token|api[-_]?key|key|jwt)\s+(?=\S)/i;
// The shortest value under a name that is often no key (?key=status) that can be one.
const MIN_WEAK = 6;

// What gives a key away inside any other text: a user and password in an address, "Bearer x", "api_key=x" (or
// "api_key": "x", escaped quotes included) and <apiKey>x</apiKey>. Lengths are bounded, so a long text stays quick.
const SIGN_IN = /:\/\/([^\s/?#"'<>\\@:]{0,200}:[^\s/?#"'<>\\@]{1,300})(?=@)/g;
const SCHEMED = /\b(?:bearer|basic)\s{1,5}([^\s"'\\,;&<>]{8,})/gi;
// A {{column}} next to a key is read whole, with the spaces in its name; here next to the other, which can end sooner.
const SCHEMED_COLUMN = /\b(?:bearer|basic)\s{1,5}((?:\{\{[^{}]*\}\}|[^\s"'\\,;&<>]){8,200})/gi;
const NAMED = /([\w.-]{1,60})\\*["']?\s{0,5}[:=]\s{0,5}\\*["']?/g;
// What follows: its start says whether it is a key, then all of it is, to what ends it outside a {{column}}. (One
// pattern for all of it runs out of stack on a value of some MB.)
const VALUE_START = /(?:\{\{[^{}]*\}\}|[^\s"'\\,;&<>]){1,200}/y;
function valueEnd(text: string, start: number): number {
  const ends = /\{\{[^{}]*\}\}|[\s"'\\,;&<>]/g;
  ends.lastIndex = start;
  for (let m = ends.exec(text); m; m = ends.exec(text)) if (m[0].length === 1) return m.index;
  return text.length;
}
const ELEMENT = /<([\w:.-]{1,60})(?:\s[^<>]{0,200})?>\s{0,200}([^\s<>]{4,})(?=\s{0,200}<)/g;
// A form's part sent as multipart, and a key as the part of a path after its name (/token/x).
const PART = /name="([\w.-]{2,60})"[^\r\n]{0,200}\r?\n(?:[^\r\n]{1,200}\r?\n){0,3}\r?\n(\S{4,})/g;
const IN_PATH = /\/([\w.-]{2,60})\/([^\s/?#"'\\&<>{}]{16,})/g;
// {"name": "api_key", "value": "x"}: the two halves of a pair.
const LABEL = /^(?:name|key|field|header|param|parameter)$/i;
const HALF = /^(?:name|value|field|header|param|parameter)$/i;

// A {{name}} is a reference, unless there is a key in the braces, alone or after a word ({{my abc…}}).
const nameIn = (ref: string) => ref.slice(2, -2).trim();
const isKeyInBraces = (ref: string, isRef: IsRef): boolean => {
  const name = nameIn(ref);
  return !isRef(name) && (name.search(TOKEN_RE) >= 0 || name.split(/[\s"':=,;]+/).some(looksLikeKey));
};

// spans (in order) without what they take of a reference: hiding a part of {{name}} or /name would break it, and the
// key next to it stays hidden. Of other braces, all of them: what comes back in a stand-in's braces loses them.
export function outsideRefs(text: string, spans: Span[], isRef: IsRef): Span[] {
  if (spans.length === 0) return spans;
  const braces = [...text.matchAll(REFS)].map(m => ({ from: m.index, to: m.index + m[0].length,
    ref: isRef(nameIn(m[0])) }));
  let first = 0; // both are in order
  return spans.flatMap(([a, b]): Span[] => {
    const before = /\/([a-zA-Z0-9_-]*)$/.exec(text.slice(Math.max(0, a - 200), a));
    const after = /^[a-zA-Z0-9_-]*/.exec(text.slice(b, b + 200))![0];
    if (before && isRef(before[1] + text.slice(a, b) + after)) return [];
    while (first < braces.length && braces[first].to <= a) first++;
    const cut: typeof braces = [];
    for (let i = first; i < braces.length && braces[i].from < b; i++) {
      if (a > braces[i].from || b < braces[i].to) cut.push(braces[i]);
    }
    for (const { from, to, ref } of cut) {
      if (!ref) { a = Math.min(a, from); b = Math.max(b, to); } else if (from <= a) a = to; else b = from;
    }
    return a < b ? [[a, b]] : [];
  });
}

// Text in a key's place that is no key: nothing, a sample, or only references, after a scheme's
// word or before the end of the JSON around one.
export function isNoKey(text: string, isRef: IsRef): boolean {
  const t = text.trim();
  if (!t || (t.length <= 100 && SAMPLE.test(t))) return true;
  const slash = SLASH_REF.exec(t)?.[1];
  if (slash !== undefined && isRef(slash)) return true;
  return t.includes('{{') && /^(?:bearer|basic|token)?[\s:}\]]*$/i
    .test(t.replace(REFS, ref => (isKeyInBraces(ref, isRef) ? 'key' : '')));
}

// The same for what outsideRefs leaves of a key. Braces that are no column are in it only for the key a rule found in
// them, however it looks ({{token: abc}}), so they are one: a digit, which no sample has.
export const isOnlyRefs = (text: string, isRef: IsRef): boolean =>
  isNoKey(text.replace(REFS, ref => (isRef(nameIn(ref)) ? ref : '0')), isRef);

// Whether a value under this name is a key's: always for a strong name (api_key, password), for one that is often no
// key (?key=status, ?auth=none) when it has a digit in it or is one long run of letters. More names than a cURL
// command's (session_id, jwt, otp): hiding one too many costs nothing here.
const MORE_NAMES = new RegExp('^x?(?:pat|otp|pin|jwt|sid|bearer|cookie|setcookie|appid|accesscode)$'
  + '|pass(?:code)?$|session?id$|sig$');
function strengthOf(name: string): 'strong' | 'weak' | null {
  const n = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  return n === 'pass' || n === 'pw' ? 'strong' : keyParamStrength(name) ?? (MORE_NAMES.test(n) ? 'weak' : null);
}
function countsAsKey(name: string, value: string, reads: Reads): boolean {
  if (reads.heldKey?.(name, value)) return true;
  const strength = strengthOf(name);
  if (strength !== 'weak') return strength === 'strong';
  const own = value.replace(REFS, '').trim();
  return (own.length >= MIN_WEAK && /\d/.test(own)) || /^[A-Za-z]{16,}$/.test(own);
}

const wholeFrom = (text: string, start: number, reads: Reads): Span[] => {
  if (isNoKey(text.slice(start), reads.isRef)) return [];
  return [[text.length - text.slice(start).trimStart().length, text.trimEnd().length]];
};

// The keys in a text that isn't in a key's place itself. May overlap.
export function textSpots(text: string, reads: Reads): Span[] {
  const out: Span[] = [...text.matchAll(TOKEN_RE)].map(m => [m.index, m.index + m[0].length]);
  const add = (m: RegExpMatchArray, value: string, end = m.index! + m[0].length) => {
    if (!isNoKey(value, reads.isRef)) out.push([m.index! + m[0].length - value.length, end]);
  };
  for (const m of text.matchAll(SIGN_IN)) if (!m[1].split(':').every(p => isNoKey(p, reads.isRef))) add(m, m[1]);
  for (const m of text.matchAll(SCHEMED)) add(m, m[1]);
  for (const m of text.matchAll(SCHEMED_COLUMN)) add(m, m[1], valueEnd(text, m.index + m[0].length));
  for (const re of [ELEMENT, PART]) for (const m of text.matchAll(re)) if (countsAsKey(m[1], m[2], reads)) add(m, m[2]);
  for (const m of text.matchAll(IN_PATH)) if (strengthOf(m[1]) && looksLikeKey(m[2])) add(m, m[2]);
  // Name by name, each value read apart: it can hold an address with a key in it (url=https://x.co/?api_key=…).
  let done = 0;
  for (const m of text.matchAll(NAMED)) {
    const at = m.index + m[0].length;
    if (at < done || !(strengthOf(m[1]) || reads.heldKey?.(m[1], ''))) continue;
    VALUE_START.lastIndex = at;
    const start = VALUE_START.exec(text);
    if (!start || start[0].length < 4 || !countsAsKey(m[1], start[0], reads)) continue;
    if (isNoKey(start[0], reads.isRef)) continue;
    done = valueEnd(text, at);
    out.push([at, done]);
  }
  return out;
}

export function headerSpots(name: string, value: string, reads: Reads): Span[] {
  const lower = name.trim().toLowerCase();
  const held = reads.heldKey?.(name, value);
  const scheme = (/^(?:proxy-)?authorization$/.test(lower) ? SCHEME.exec(value) : null) ?? BEARER.exec(value)
    ?? (held ? WORD.exec(value) : null);
  return scheme || isKeyHeader(lower) ? wholeFrom(value, scheme?.[0].length ?? 0, reads)
    : fieldSpots(name, value, reads);
}

// A header's name, or a whole "Name: value" typed into its box.
export function headerNameSpots(name: string, reads: Reads): Span[] {
  const at = name.indexOf(':') + 1;
  return at === 0 ? textSpots(name, reads)
    : headerSpots(name.slice(0, at - 1), name.slice(at), reads).map(([a, b]) => [a + at, b + at]);
}

// A query parameter, a form field or a JSON field.
export function fieldSpots(name: string, value: string, reads: Reads): Span[] {
  if (countsAsKey(name, value, reads)) return wholeFrom(value, 0, reads);
  const spots = textSpots(value, reads);
  if (!value.includes('%')) return spots;
  // An address with a user and password in it, encoded to be a parameter, or another key that is only seen decoded.
  let plain = value;
  try { plain = decodeURIComponent(value); } catch { /* not encoded */ }
  return textSpots(plain, reads).length > spots.length ? wholeFrom(value, 0, reads) : spots;
}

// "a=1&b=2": an address's query (or what follows its #), or a form body.
export function pairSpots(text: string, reads: Reads): Span[] {
  const out: Span[] = [];
  let at = 0;
  const read = (end: number) => {
    const pair = text.slice(at, end), eq = pair.indexOf('=');
    const name = eq < 0 ? pair : pair.slice(0, eq);
    for (const [a, b] of textSpots(name, reads)) out.push([at + a, at + b]);
    const from = at + eq + 1;
    if (eq >= 0) for (const [a, b] of fieldSpots(name, pair.slice(eq + 1), reads)) out.push([from + a, from + b]);
    at = end + 1;
  };
  // A {{column}} whole: its name can have a "&" in it. Other braces with fields in them ({{a=1&b=2}}) are read apart.
  const isWhole = (braces: string) => reads.isRef(nameIn(braces)) || !braces.includes('=');
  const ends = /\{\{[^{}]*\}\}|&/g;
  for (let m = ends.exec(text); m; m = ends.exec(text)) {
    if (m[0] === '&') read(m.index); else if (!isWhole(m[0])) ends.lastIndex = m.index + 2;
  }
  read(text.length);
  return out;
}

// A JSON body, read as text: with a {{name}} in it, it often isn't JSON yet. A list's items go by the list's name, a
// "value" by the name beside it or the one its object has ({"auth": {"value": "x"}}). The half of a pair is no name
// that held a key: it says nothing about the other pairs. A "value" with no other name is one.
export function jsonSpots(text: string, all: Reads): Span[] {
  const reads: Reads = { ...all, ...(all.heldKey ? {
    heldKey: (n, v) => !HALF.test(n) && all.heldKey!(n, v) } : {}) };
  const out: Span[] = textSpots(text, reads);
  let name = '', label = '', value: { at: number; text: string } | null = null;
  const add = (at: number, spots: Span[]) => { for (const [a, b] of spots) out.push([at + a, at + b]); };
  for (const m of text.matchAll(/\{\{[^{}]*\}\}|[{}]|"((?:[^"\\]|\\[\s\S])*)(?:"(\s*:)?|\\?$)|\d[\d.]*/g)) {
    if (m[0].startsWith('{{')) continue;
    if (m[0] === '{' || m[0] === '}') {
      if (value && !label) add(value.at, fieldSpots('value', value.text, all));
      label = m[0] === '{' ? name : '';
      value = null;
      continue;
    }
    const at = m.index + (m[1] === undefined ? 0 : 1), found = m[1] ?? m[0];
    if (m[2] !== undefined) { name = found; add(at, textSpots(found, reads)); continue; }
    // A count, a port, a page.
    if (m[1] === undefined && found.length < MIN_WEAK && !reads.heldKey?.(name, found)) continue;
    add(at, fieldSpots(name, found, reads));
    if (LABEL.test(name)) label = found;
    if (name.toLowerCase() === 'value') value = { at, text: found };
    if (label && value) { add(value.at, fieldSpots(label, value.text, reads)); value = null; }
  }
  return out;
}

// A user and password typed with a "/", "?" or "#" in it ("https://me:12/x@api.acme.com"): the host ends there as
// the address is read, so the call fails, but the person meant a password. end: the @'s place. Not "host:8080/a@b".
const MEANT = /^(\s*(?:https?:\/\/|(?![a-z][a-z0-9+.-]*:\/\/)))([^\s@/?#:]+):([^\s@/?#]*)[/?#][^\s@]*(?=@)/i;
export function meantSignIn(address: string): { start: number; end: number } | null {
  const m = MEANT.exec(address);
  if (!m || (/^(?:\d*|\{\{[^{}]*\}\})$/.test(m[3]) && /\.|\{\{|^localhost$|^\[/i.test(m[2]))) return null;
  // Nor an address the URL parser reads as a website already, however it is written ("api%2Eacme.com:443\/@evil.com").
  const text = /^\s*https?:/i.test(address) ? address : `https://${address.trim()}`;
  try { if (/\.|^\[/.test(new URL(text).hostname)) return null; } catch { /* it isn't one */ }
  return { start: m[1].length, end: m[0].length };
}
