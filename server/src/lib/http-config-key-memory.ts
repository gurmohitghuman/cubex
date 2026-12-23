// The keys an HTTP API column's form held before, so AI fix this (http-config-keys.ts) still knows one that a fix put
// where neither its name nor its format says key (X-Trace: abc…). The form sends the requests it held: as it was
// opened, each one a template, a cURL command or an AI helper put in it, and each one the model was asked about:
//   - a text that was a key once is one wherever it is now, however it is written there;
//   - a header or field that held a key, or a place for one (YOUR_API_KEY), holds one: a new key is often typed there.
// What it can't know: a key in such a place in a form that was closed since, as with any key pasted there.
import { hideKeys, type HelperConfig, type HiddenKey, type HiddenKeys } from './http-config-keys';
import { anyWriting } from './http-config-key-echo';
import { plainName, type IsRef, type Span } from './http-config-key-spots';

export interface KnownKeys { keys: HiddenKey[]; names: Set<string>; spots: (text: string) => Span[] }

// Shorter than this, a text is too common to look for: a new place of it is known by its name only.
const MIN_TEXT = 6;
// Above this, a text is looked for in the ways Cubex writes it, not in every other (a pattern that long fails).
const MAX_WRITTEN = 500;

// What a key may have become in a new place: a sign-in from the address (user:password) whole, in base64, or its
// password alone.
function textsOf({ plain, pair }: HiddenKey): string[] {
  const half = plain.slice(plain.indexOf(':') + 1);
  return [...new Set([plain, ...(pair ? [plain.replace(/^:|:$/g, ''), half,
    Buffer.from(plain.includes(':') ? plain : `${plain}:`, 'utf8').toString('base64')] : [])].map(t => t.trim()))]
    .filter(t => t.length >= MIN_TEXT);
}
const literal = (t: string) => t.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
function patternsOf(text: string): RegExp[] {
  if (text.length > MAX_WRITTEN) {
    const encoded = (() => { try { return encodeURIComponent(text); } catch { return text; } })();
    return [...new Set([text, encoded, JSON.stringify(text).slice(1, -1)])].map(t => new RegExp(literal(t), 'g'));
  }
  return [anyWriting(text)];
}

// "X-Trace: Token [KEY_1]", "q=[KEY_1]", "q": "YOUR_API_KEY": the names whose whole value is a key or a sample of one.
const HOLDS = new RegExp('([\\w.-]{1,60})\\\\?["\']?\\s{0,5}[:=]\\s{0,5}\\\\?["\']?(?:[A-Za-z][A-Za-z-]{0,30}\\s{1,5})?'
  + '(?:\\[KEY_\\d+\\]|<[^<>\\d]{0,40}(?:key|token|secret|password)[^<>\\d]{0,40}>'
  + '|your[_ -][a-z_ -]{0,40}(?:key|token|secret|password)(?:[_ -]here)?)(?=\\\\?["\']|\\s*(?:[,;&}\\]\\n]|$))', 'gi');
// The half of a pair ({"name": "X-Trace", "value": "…"}) says nothing about the other pairs in a body.
const HALF = /^(?:name|value|field|header|param|parameter)$/;
function namesHolding(shown: HelperConfig): string[] {
  const line = (sign: string) => (p: { key: string; value: string }) => `${p.key.trim()}${sign}${p.value}`;
  return [shown.endpointUrl ?? '', shown.body ?? '', ...(shown.headers ?? []).map(line(':')),
    ...(shown.queryParams ?? []).map(line('='))]
    .flatMap(text => [...text.matchAll(HOLDS)].map(m => plainName(m[1]))).filter(name => name && !HALF.test(name));
}

// earlier: oldest first, as each was read with what the ones before it said.
export function knownKeys(earlier: unknown, isRef: IsRef): KnownKeys {
  const patterns = new Map<string, RegExp[]>();
  const known: KnownKeys = {
    keys: [], names: new Set(),
    spots: text => [...patterns.values()].flat().flatMap(re =>
      [...text.matchAll(re)].map((m): Span => [m.index, m.index + m[0].length])),
  };
  const add = (keys: HiddenKeys) => {
    for (const key of keys.values()) {
      known.keys.push(key);
      for (const text of textsOf(key)) if (!patterns.has(text)) patterns.set(text, patternsOf(text));
    }
  };
  for (const config of Array.isArray(earlier) ? earlier : []) {
    if (!config || typeof config !== 'object') continue;
    const { config: shown, keys } = hideKeys(config as HelperConfig, isRef, known);
    add(keys);
    for (const name of namesHolding(shown)) known.names.add(name);
  }
  return known;
}
