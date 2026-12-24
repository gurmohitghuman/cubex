// The keys an HTTP API column's form held before, so AI fix this (http-config-keys.ts) still knows one that a fix put
// where neither its name nor its format says key (X-Trace: abc…). The form sends the requests it held: as it was
// opened, each one a template, a cURL command or an AI helper put in it, and each one the model was asked about:
//   - a text that was a key once is one wherever it is now, however it is written there;
//   - a header or field that held a key, or a place for one (YOUR_API_KEY), holds one: a new key is often typed there.
// They come oldest first and are only added to, and each is read with what the ones before it said, the one asked about
// last: so whatever was hidden once is found again in the same way every time after. Then all are read again while one
// says something new, whatever their order.
// What it can't know: a key in such a place in a form that was closed since, as with any key pasted there.
import { hideKeys, withoutHost, type HelperConfig, type HiddenKey, type HiddenKeys } from './http-config-keys';
import { isWritingOf, joinSpans, keyFinder } from './http-config-key-writings';
import type { IsRef, Span } from './http-config-key-spots';
import { TEMPLATE_TOKEN_RE } from './template-tokens';

// spots: the known keys in a text. holds: whether a name held a key before and value is one now, for all that is known;
// an empty value asks if it is worth reading. Every name the reader comes by is asked about, so it is learned here too.
// same: the known key that a text is, in the writing of another place.
export interface KnownKeys {
  spots: (text: string) => Span[];
  holds: (name: string, value: string) => boolean;
  same: (text: string) => string | undefined;
}

// Shorter than this, a key is too common a text to look for: it is one only as the whole value of a header or field.
const MIN_TEXT = 6;
// And shorter than this, it says nothing anywhere else ("1", "yes").
const MIN_WHOLE = 4;
// From this length on, a key with a digit in it is no word of a sentence.
const MIN_SHOWN = 8;
// Times one request is read: a key found in one place can be in another of it, whose name then holds one.
const MAX_READS = 6;
// The longest text around a key, or sample of one, that is looked at for what it is.
const MAX_AROUND = 200;
// What may be around a key that is the whole value: up to three words before it ("Api Token abc…", "key=abc…").
const BEFORE = /^[\s"'\\]*(?:[A-Za-z][\w.-]{0,30}(?:\s*[=:]\s*|\s+)){0,3}/;
const ALONE = new RegExp(`${BEFORE.source}[^\\p{L}\\p{N}]*$`, 'u');
const NOTHING = /^[^\p{L}\p{N}]*$/u;
const WORD = '(?:key|token|secret|password)';
const SAMPLE = new RegExp(`${BEFORE.source}(?:<[^<>\\d]{0,40}${WORD}[^<>\\d]{0,40}>`
  + `|your[_ -][a-z_ -]{0,40}${WORD}(?:[_ -]here)?)[\\s"'\\\\]*$`, 'i');
const COLUMNS = /\{\{[^{}]*\}\}/g;
// What separates a key from other text in a value ("v1;abc…;end"). Next to anything else it is a part of a longer one.
const APART = /[\s;,=:"'&/()<>[\]{}|\\]+/;

const decoded = (text: string): string => { try { return decodeURIComponent(text); } catch { return text; } };
// A name by its letters and digits, of any alphabet; or as it is, when it has none.
const plainName = (name: string): string =>
  decoded(name).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') || decoded(name).trim();

// What a key may have become in a new place: a user:password whole or its password alone, and in base64 when it was a
// sign-in in the address.
const textsOf = ({ plain, pair }: HiddenKey): string[] => [...new Set([plain,
  ...(/^[^\s:]*:[^\s:]*$/.test(plain) ? [plain.replace(/^:|:$/g, ''), plain.slice(plain.indexOf(':') + 1)] : []),
  ...(pair ? [plain.replace(/^:|:$/g, ''), plain.slice(plain.indexOf(':') + 1),
    Buffer.from(plain.includes(':') ? plain : `${plain}:`, 'utf8').toString('base64')] : []),
].map(t => t.trim()))].filter(t => t.length >= MIN_WHOLE);

function memory() {
  const keys = new Map<string, HiddenKey>(), names = new Set<string>(), texts = new Set<string>();
  const finder = keyFinder(), short = keyFinder();
  // Each to the end of its letters and digits: a new key can begin with an old one that was cut off.
  const spots = (text: string): Span[] => {
    if (text.length < MIN_TEXT) return [];
    const out: Span[] = [];
    for (const [a, b] of joinSpans(finder.find(text).map((f): Span => [f.a, f.b]))) {
      const last = out[out.length - 1];
      if (last && b <= last[1]) continue;
      let end = b;
      while (/[A-Za-z0-9]/.test(text.charAt(end))) end++;
      if (last && a < last[1]) last[1] = end; else out.push([a, end]);
    }
    return out;
  };
  const isShort = (value: string) => {
    const text = value.replace(BEFORE, '').trim();
    return short.find(text).some(({ a, b }) => a === 0 && b === text.length);
  };
  const holds = (name: string, value: string): boolean => {
    if (value === '') return true;
    const n = plainName(name);
    if (!n || /^https?$/.test(n)) return false; // "https://…" is no name with a value
    const found = spots(value);
    if (found.length === 0) {
      if (value.length <= MAX_AROUND && (SAMPLE.test(decoded(value)) || isShort(decoded(value)))) names.add(n);
      return names.has(n);
    }
    // What is before the known keys in it, and after and between them, its columns aside.
    const around = value.length - found.reduce((sum, [a, b]) => sum + b - a, 0);
    if (around > MAX_AROUND) return names.has(n);
    const before = decoded(value.slice(0, found[0][0]).replace(COLUMNS, ' '));
    const after = decoded(found.map(([, b], i) => value.slice(b, found[i + 1]?.[0])).join('\n').replace(COLUMNS, ' '));
    if (ALONE.test(before) && NOTHING.test(after)) names.add(n);
    // A known key in it is hidden by itself, and what is around it stays readable, unless that can be a key too: glued
    // to it, or as long as one ("id:secret"), but for a word before it ("Bearer").
    const isApart = before.split(APART).every(t => t.length < MIN_TEXT || /^[A-Za-z_-]+\d{0,2}$/.test(t))
      && after.split(APART).every(t => t.length < MIN_TEXT)
      && found.every(([a, b]) => (a === 0 || APART.test(value[a - 1])) && (b === value.length || APART.test(value[b])));
    return names.has(n) && !isApart;
  };
  const same = (text: string) => finder.find(text).find(({ a, b, key }) =>
    a === 0 && b === text.length && isWritingOf(text, key))?.key;
  const add = (hidden: HiddenKeys) => {
    for (const key of hidden.values()) {
      if (keys.has(key.plain)) continue;
      keys.set(key.plain, key);
      for (const text of textsOf(key)) {
        if (texts.has(text)) continue;
        texts.add(text);
        if (text.length < MIN_TEXT) short.add(text); else finder.add(text, Object.values(key.raw));
      }
    }
  };
  // A key that is a plain word can be in any text, the model's instructions included: only the rules hide it.
  const shows = (text: string) => finder.find(text).some(({ key }) => key.length >= MIN_SHOWN && /\d/.test(key));
  const size = () => names.size + texts.size;
  // Whether a text can say something new since it was read, when size was then. A long one is looked through first: a
  // key is in it only with its longest run of letters and digits, in every writing.
  const isNews = (text: string, then: { size: number; texts: number }) => {
    if (size() === then.size) return false;
    const added = texts.size - then.texts;
    if (text.length < 2_000 || size() - then.size > added || added > 100) return true;
    const more = [...texts].slice(then.texts);
    const small = text.toLowerCase();
    return more.some(key => small.includes((key.match(/[A-Za-z0-9]+/g) ?? [''])
      .reduce((a, b) => (b.length > a.length ? b : a)).toLowerCase()));
  };
  return { keys, spots, holds, same, add, shows, size, isNews, now: () => ({ size: size(), texts: texts.size }) };
}

// A request as its address, headers, parameters and body, each alone: most stay the same from one to the next. The body
// last: it is the long one, and is read again when another says something new.
function partsOf(config: HelperConfig): HelperConfig[] {
  const { endpointUrl, body, headers, queryParams } = config;
  return [{ endpointUrl }, ...(Array.isArray(headers) ? headers : []).map(h => ({ headers: [h] })),
    ...(Array.isArray(queryParams) ? queryParams : []).map(p => ({ queryParams: [p] })), { body }];
}

// Two parts are readable on purpose, and hold a name more often than a key (?app_id=ABC123 of abc123.acme.com).
const toCheck = (name: string, value: unknown) => (name === 'responseMapping' ? undefined
  : name === 'endpointUrl' && typeof value === 'string' ? withoutHost(value) : value);

// hideKeys, with what the form's earlier requests say is a key. old: the keys this request no longer holds. shows:
// whether the message that is about to be sent still has a key in it. It is asked last, about all of it, so that a
// place none of the rules here thought of ends in no request to the model, not in one with the key.
export function hideKnownKeys(config: HelperConfig, earlier: unknown, isRef: IsRef):
  { config: HelperConfig; keys: HiddenKeys; old: HiddenKey[]; shows: (message: object) => boolean } {
  const known = memory();
  // How much was known when a part was read last.
  const read = new Map<string, { size: number; texts: number }>();
  // Reads all of them until none says anything new.
  const learn = <T,>(all: T[], from: (one: T) => void) => {
    for (let i = 0; i < MAX_READS; i++) {
      const before = known.size();
      all.forEach(from);
      if (known.size() === before) return;
    }
  };
  const requests = [...(Array.isArray(earlier) ? earlier : []), config].filter(one => one && typeof one === 'object')
    .map(one => partsOf(one).map(part => ({ part, text: JSON.stringify(part) })));
  learn(requests, parts => learn(parts, ({ part, text }) => {
    const then = read.get(text);
    if (then && !known.isNews(text, then)) return;
    read.set(text, known.now());
    known.add(hideKeys(part, isRef, known).keys);
  }));
  const hidden = hideKeys(config, isRef, known);
  known.add(hidden.keys);
  const now = new Set([...hidden.keys.values()].map(key => key.plain));
  return { ...hidden, old: [...known.keys.values()].filter(key => !now.has(key.plain)),
    shows: message => known.shows(JSON.stringify(message, toCheck).replace(TEMPLATE_TOKEN_RE,
      (ref, inBraces?: string, afterSlash?: string) => (isRef((inBraces ?? afterSlash)!.trim()) ? '\0' : ref))) };
}
