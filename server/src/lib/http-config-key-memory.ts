// The keys an HTTP API column's form held before, so AI fix this (http-config-keys.ts) still knows one that a fix put
// where neither its name nor its format says key (X-Trace: abc…). The form sends the requests it held: as it was
// opened, each one a template, a cURL command or an AI helper put in it, and each one the model was asked about:
//   - a text that was a key once is one wherever it is now, however it is written there;
//   - a header or field that held a key, or a place for one (YOUR_API_KEY), holds one: a new key is often typed there.
// They come oldest first and are only added to, and each is read with what the ones before it said, the one asked about
// last: so whatever was hidden once is found again in the same way every time after. Then all are read again while one
// says something new, whatever their order.
// What it can't know: a key in such a place in a form that was closed since, as with any key pasted there.
import { hideKeys, type HelperConfig, type HiddenKey, type HiddenKeys } from './http-config-keys';
import { joinSpans, keyText, readText, type KeyText } from './http-config-key-writings';
import type { IsRef, Span } from './http-config-key-spots';

// spots: the known keys in a text. holds: whether a name held a key before and value is one now, for all that is known;
// an empty value asks if it is worth reading. Every name the reader comes by is asked about, so it is learned here too.
export interface KnownKeys { spots: (text: string) => Span[]; holds: (name: string, value: string) => boolean }

// Shorter than this, a key is too common a text to look for: it is one only as the whole value of a header or field.
const MIN_TEXT = 6;
// And shorter than this, it says nothing anywhere else ("1", "yes").
const MIN_WHOLE = 4;
// Times one request is read: a key found in one place can be in another of it, whose name then holds one.
const MAX_READS = 6;
// The half of a pair ({"name": "X-Trace", "value": "…"}) says nothing about the other pairs in a body.
const HALF = /^(?:name|value|field|header|param|parameter)$/;
const plainName = (name: string) => name.toLowerCase().replace(/%[0-9a-f]{2}/g, '').replace(/[^a-z0-9]/g, '');
// What may be around a key that is the whole value: up to three words before it ("Api Token abc…").
const BEFORE = /^[\s"'\\]*(?:[A-Za-z][A-Za-z_-]{0,30}\s+){0,3}/;
const ALONE = new RegExp(`${BEFORE.source}[\\s"'\\\\]*$`);
const WORD = '(?:key|token|secret|password)';
const SAMPLE = new RegExp(`${BEFORE.source}(?:<[^<>\\d]{0,40}${WORD}[^<>\\d]{0,40}>`
  + `|your[_ -][a-z_ -]{0,40}${WORD}(?:[_ -]here)?)[\\s"'\\\\]*$`, 'i');
// What separates a key from other text in a value. Next to anything else it is a part of a longer one.
const APART = /[\s;,=:"'&/()<>[\]{}|\\]/;

// What a key may have become in a new place: a sign-in from the address (user:password) whole, in base64, or its
// password alone.
const textsOf = ({ plain, pair }: HiddenKey): string[] => [...new Set([plain, ...(pair ? [
  plain.replace(/^:|:$/g, ''), plain.slice(plain.indexOf(':') + 1),
  Buffer.from(plain.includes(':') ? plain : `${plain}:`, 'utf8').toString('base64'),
] : [])].map(t => t.trim()))].filter(t => t.length >= MIN_WHOLE);

function memory() {
  const keys = new Map<string, HiddenKey>(), names = new Set<string>();
  const texts = new Map<string, KeyText>(), short = new Set<string>();
  // Each to the end of its letters and digits: a new key can begin with an old one that was cut off.
  const spots = (text: string): Span[] => {
    if (texts.size === 0 || text.length < MIN_TEXT) return [];
    const find = readText(text);
    return joinSpans(joinSpans([...texts.values()].flatMap(find))
      .map(([a, b]) => [a, b + /^[A-Za-z0-9]*/.exec(text.slice(b))![0].length]));
  };
  const holds = (name: string, value: string): boolean => {
    if (value === '') return true;
    const n = plainName(name);
    if (!n || HALF.test(n)) return false;
    const found = spots(value);
    const rest = found.reduceRight((t, [a, b]) => t.slice(0, a) + t.slice(b), value);
    if (found.length > 0 ? ALONE.test(rest) : value.length < 200 && (SAMPLE.test(value)
      || (short.size > 0 && short.has(keyText(value.replace(BEFORE, '').trim()).plain)))) names.add(n);
    const isApart = (c: string | undefined) => c === undefined || APART.test(c);
    return names.has(n) && !(found.length > 0 && found.every(([a, b]) => isApart(value[a - 1]) && isApart(value[b])));
  };
  const add = (hidden: HiddenKeys) => {
    for (const key of hidden.values()) {
      if (keys.has(key.plain)) continue;
      keys.set(key.plain, key);
      for (const text of textsOf(key)) {
        if (text.length < MIN_TEXT) short.add(keyText(text).plain);
        else if (!texts.has(text)) texts.set(text, keyText(text));
      }
    }
  };
  // How much is known, and whether a text (in small letters) can say something new since it was read with less.
  const size = () => [names.size + short.size, texts.size];
  const isNews = (text: string, [some, looked]: number[]) => names.size + short.size > some
    || [...texts.values()].slice(looked).some(({ run }) => text.includes(run));
  return { keys, spots, holds, add, size, isNews };
}

// A request as its address, headers, parameters and body, each alone: most stay the same from one to the next. The body
// last: it is the long one, and is read again when another says something new.
function partsOf(config: HelperConfig): HelperConfig[] {
  const { endpointUrl, body, headers, queryParams } = config;
  return [{ endpointUrl }, ...(Array.isArray(headers) ? headers : []).map(h => ({ headers: [h] })),
    ...(Array.isArray(queryParams) ? queryParams : []).map(p => ({ queryParams: [p] })), { body }];
}

// hideKeys, with what the form's earlier requests say is a key. old: the keys this request no longer holds.
export function hideKnownKeys(config: HelperConfig, earlier: unknown, isRef: IsRef):
  { config: HelperConfig; keys: HiddenKeys; old: HiddenKey[] } {
  const known = memory();
  // How much was known when a part was read last.
  const read = new Map<string, number[]>();
  // Reads all of them until none says anything new.
  const learn = <T,>(all: T[], from: (one: T) => void) => {
    for (let i = 0; i < MAX_READS; i++) {
      const before = known.size().join();
      all.forEach(from);
      if (known.size().join() === before) return;
    }
  };
  const requests = [...(Array.isArray(earlier) ? earlier : []), config].filter(one => one && typeof one === 'object')
    .map(one => partsOf(one).map(part => ({ part, text: JSON.stringify(part) })));
  learn(requests, parts => learn(parts, ({ part, text }) => {
    const last = read.get(text);
    if (last && !known.isNews(text.toLowerCase(), last)) return;
    read.set(text, known.size());
    known.add(hideKeys(part, isRef, known).keys);
  }));
  const hidden = hideKeys(config, isRef, known);
  const now = new Set([...hidden.keys.values()].map(key => key.plain));
  return { ...hidden, old: [...known.keys.values()].filter(key => !now.has(key.plain)) };
}
