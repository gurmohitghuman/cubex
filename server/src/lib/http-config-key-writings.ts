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

// In order, and one where they overlap.
export function joinSpans(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a < last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
}

// Texts looked for all at once, by how they start: reading a text takes as long for one as for thousands of them.
const START = 6;
const FEW = 12;
interface Sought<T> { text: string; what: T }
function lookup<T>() {
  const long: Sought<T>[] = [], short: Sought<T>[] = [], byStart = new Map<string, Sought<T>[]>();
  return {
    add(text: string, what: T): void {
      if (!text) return;
      const one = { text, what }, start = text.slice(0, START);
      if (text.length < START) { short.push(one); return; }
      long.push(one);
      const same = byStart.get(start);
      if (same) same.push(one); else byStart.set(start, [one]);
    },
    // Each place of each, none of one text over another of the same.
    each(inText: string, found: (at: number, text: string, what: T) => void): void {
      const few = long.length <= FEW;
      for (const { text, what } of few ? [...short, ...long] : short) {
        for (let at = inText.indexOf(text); at >= 0; at = inText.indexOf(text, at + text.length)) found(at, text, what);
      }
      if (few) return;
      const next = new Map<Sought<T>, number>();
      for (let at = 0; at + START <= inText.length; at++) {
        for (const one of byStart.get(inText.slice(at, at + START)) ?? []) {
          if (at < (next.get(one) ?? 0) || !inText.startsWith(one.text, at)) continue;
          next.set(one, at + one.text.length);
          found(at, one.text, one.what);
        }
      }
    },
  };
}

// How much of the backslashes after a key are its own: as many as it ends in, or twice that for each time it was
// escaped. One more is the next character's.
function ownSlashes(after: string, key: string): number {
  if (!/^\\+$/.test(after)) return after.length;
  let own = /\\*$/.exec(key)![0].length || 1;
  while (own * 2 <= after.length) own *= 2;
  return Math.min(own, after.length);
}

export interface Found { a: number; b: number; key: string }
// Finds any number of keys in a text.
export function keyFinder() {
  const plains = lookup<{ key: string; startsBare: boolean; slashes: boolean }>(), forms = lookup<string>();
  let isEmpty = true;
  return {
    // written: how it was somewhere, next to the ways Cubex writes it. Looked for as they are too, since next to other
    // text the two can read as one (a key's "ac" after a "%").
    add(key: string, written: string[] = []): void {
      isEmpty = false;
      const { bytes, slashes } = readPlain(key);
      plains.add(bytes, { key, slashes, startsBare: /^[A-Za-z0-9]/.test(key) });
      let encoded = key;
      try { encoded = encodeURIComponent(key); } catch { /* half a character */ }
      const small = encoded.replace(/%../g, code => code.toLowerCase());
      const all = [key, encoded, small, JSON.stringify(key).slice(1, -1), ...written];
      for (const form of new Set(all)) forms.add(form, key);
    },
    find(text: string): Found[] {
      const out: Found[] = [];
      if (isEmpty) return out;
      const { bytes, at } = readPlain(text);
      plains.each(bytes, (s, plain, { key, startsBare, slashes }) => {
        const e = s + plain.length - 1;
        if (!at) { out.push({ a: s, b: e + 1, key }); return; }
        // Backslashes at its end aren't in what is read plain: they are all there is before the next character.
        const own = slashes ? ownSlashes(text.slice(at.to[e], at.bare[e + 1] ?? text.length), key) : 0;
        out.push({ a: (startsBare ? at.bare : at.from)[s], b: at.to[e] + own, key });
      });
      if (at) forms.each(text, (a, form, key) => out.push({ a, b: a + form.length, key }));
      return out;
    },
  };
}

// Whether text is key, written another way: escaped or encoded up to three times.
export function isWritingOf(text: string, key: string): boolean {
  const ways = [(t: string) => JSON.parse(`"${t}"`) as string, decodeURIComponent];
  let now = [text];
  for (let i = 0; i < 4; i++) {
    if (now.includes(key)) return true;
    now = now.flatMap(t => ways.flatMap(way => { try { return [way(t)]; } catch { return []; } }));
  }
  return false;
}
