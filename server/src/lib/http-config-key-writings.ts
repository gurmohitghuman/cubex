// Finds a key in a text in any writing: as it is, encoded for an address, or escaped for JSON or HTML, each of them
// once or more. For AI fix this: an API's error that repeats a key (http-config-key-echo.ts), and a key that a fix
// moved (http-config-key-memory.ts). Not with a pattern made from the key, which some key or text always makes slow:
// the text and the key are both read plain, every writing undone, and the one is looked for in the other.
import type { Span } from './http-config-key-spots';

// Layers of writing undone (JSON in an address in JSON…).
const MAX_LAYERS = 6;
// What is written another way: a %-code, an escape (a pair of them for one character), an HTML entity. A backslash says
// nothing by itself. Each is read in one go: what repeats in one can't begin another.
const WRITTEN = new RegExp(['%(?:25)*([0-9a-f]{2})', '\\\\+u(d[89ab][0-9a-f]{2})\\\\+u(d[c-f][0-9a-f]{2})',
  '\\\\+u([0-9a-f]{4})', '(\\\\+)',
  '&(?:amp;)*(?:#x0*([0-9a-f]{1,6})|#0*([0-9]{1,7})|(amp|lt|gt|quot|apos));'].join('|'), 'gi');
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
// As their escape reads without its backslash; and a space is a "+" in a form.
const SAME: Record<string, string> = { '\n': 'n', '\r': 'r', '\t': 't', '\b': 'b', '\f': 'f', '+': ' ' };
const PLAIN = /^[\x20-\x24\x27-\x2A\x2C-\x5B\x5D-\x7E]*$/;

// A text read plain, in UTF-8 bytes (one character each) and small letters. from, to: where each was in the text; bare:
// the same as from, without the backslashes before it. null: every one is where it was. slashes: whether it ends in
// backslashes, however they are written.
interface Plain { bytes: string; slashes: boolean; at: { from: number[]; bare: number[]; to: number[] } | null }
const bytesOf = (text: string) => Buffer.from(text, 'utf8').toString('latin1');
const fromCode = (code: number) => (code <= 0x10FFFF ? bytesOf(String.fromCodePoint(code)) : '');

function readPlain(text: string): Plain {
  if (PLAIN.test(text)) return { bytes: text.toLowerCase(), slashes: false, at: null };
  let bytes = '', from: number[] = [], bare: number[] = [], to: number[] = [];
  let i = 0, slashes = false;
  for (const c of text) {
    const own = c < '\x80' ? c : bytesOf(c);
    bytes += own;
    for (let n = 0; n < own.length; n++) { from.push(i); bare.push(i); to.push(i + c.length); }
    i += c.length;
  }
  for (let layer = 0; layer < MAX_LAYERS; layer++) {
    let out = '', done = 0, escaped = -1, found = false;
    const next: [number[], number[], number[]] = [[], [], []];
    const put = (own: string, start: number, plainStart: number, end: number) => {
      out += own;
      for (let n = 0; n < own.length; n++) {
        next[0].push(n === 0 && escaped >= 0 ? escaped : start); next[1].push(plainStart); next[2].push(end);
      }
      escaped = -1;
    };
    const copy = (end: number) => { for (let k = done; k < end; k++) put(bytes[k], from[k], bare[k], to[k]); };
    for (const m of bytes.matchAll(WRITTEN)) {
      const [, code, high, low, unit, slashes, hex, decimal, name] = m;
      const end = m.index + m[0].length;
      found = true;
      copy(m.index);
      done = end;
      if (slashes) { escaped = from[m.index]; continue; }
      put(code ? String.fromCharCode(parseInt(code, 16))
        : high ? fromCode(((parseInt(high, 16) - 0xD800) << 10) + parseInt(low, 16) - 0xDC00 + 0x10000)
          : unit ? fromCode(parseInt(unit, 16)) : hex ? fromCode(parseInt(hex, 16))
            : decimal ? fromCode(Number(decimal)) : NAMED[name.toLowerCase()],
      from[m.index], from[m.index], to[end - 1]);
    }
    if (!found) break;
    copy(bytes.length);
    slashes ||= escaped >= 0;
    bytes = out;
    [from, bare, to] = next;
  }
  return { bytes: bytes.replace(/[\n\r\t\b\f+]/g, c => SAME[c]).toLowerCase(), slashes, at: { from, bare, to } };
}

function* placesOf(part: string, text: string): Generator<number> {
  if (part) for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + part.length)) yield at;
}
// In order, and one where they overlap.
export function joinSpans(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a < last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
}

// Reads a text once, for any number of keys.
export function readText(text: string): (key: KeyText) => Span[] {
  const small = text.toLowerCase();
  let read: Plain | undefined;
  return ({ plain, forms, run, startsBare, slashes }) => {
    if (!small.includes(run)) return [];
    const { bytes, at } = read ??= readPlain(text);
    const out: Span[] = [];
    for (const s of placesOf(plain, bytes)) {
      const e = s + plain.length - 1;
      if (!at) { out.push([s, e + 1]); continue; }
      // Its own backslashes at the end aren't in what is read plain: they are all there is before the next character.
      out.push([(startsBare ? at.bare : at.from)[s], slashes ? at.bare[e + 1] ?? text.length : at.to[e]]);
    }
    // As Cubex writes it, too: next to other text the two can read as one (a key's "%" before "41").
    for (const form of at ? forms : []) for (const s of placesOf(form, text)) out.push([s, s + form.length]);
    return joinSpans(out);
  };
}

// run: its longest run of letters and digits, which is in every writing of it as it is.
export interface KeyText { plain: string; forms: string[]; run: string; startsBare: boolean; slashes: boolean }
export function keyText(key: string): KeyText {
  let encoded = key;
  try { encoded = encodeURIComponent(key); } catch { /* half a character */ }
  const { bytes: plain, slashes } = readPlain(key);
  return { plain, slashes, forms: [...new Set([key, encoded, JSON.stringify(key).slice(1, -1)])],
    run: (key.match(/[A-Za-z0-9]+/g) ?? ['']).reduce((a, b) => (b.length > a.length ? b : a)).toLowerCase(),
    startsBare: /^[A-Za-z0-9]/.test(key) };
}
