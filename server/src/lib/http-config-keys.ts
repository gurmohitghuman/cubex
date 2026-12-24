// Over 200 lines: hiding a key and putting it back must agree on every kind of place.
// The real keys in an HTTP API column's setup, hidden before an AI helper sees it and put back in what it answers
// (routes/http-ai-troubleshoot.ts). Pure. Each key becomes [KEY_1], [KEY_2]…, the same one wherever it is, so the
// model can move it (another header is a common fix) without ever reading it. Where keys are: http-config-key-spots.ts.
// A reference ({{name}}, or a /name of a column or saved key) is no secret and stays as it is. Whether a key may go
// back into the answer: http-config-key-site.ts. An error that repeats one: http-config-key-echo.ts.
import {
  fieldSpots, headerNameSpots, headerSpots, isNoKey, isOnlyRefs, jsonSpots, meantSignIn, outsideRefs, pairSpots,
  textSpots,
  type IsRef, type Reads, type Span,
} from './http-config-key-spots';
import type { KnownKeys } from './http-config-key-memory';
import { joinSpans } from './http-config-key-writings';

type Pair = { key: string; value: string };
export interface HelperConfig {
  method?: string; endpointUrl?: string; headers?: Pair[]; queryParams?: Pair[]; body?: string;
  responseMapping?: Array<{ jsonPath: string; columnName: string }>; connectionName?: string;
}
// How a text is written: as it is (a header), or escaped for the part of the request it is in. A parameter's row, the
// address's query, what follows its # and a form body are each their own: what one can hold as it is, another can't.
// typed: a sign-in with a "/" in it, which is never put back as it was.
type Place = 'text' | 'path' | 'query' | 'row' | 'hash' | 'form' | 'json' | 'signIn' | 'typed';
// A hidden key: its own text, and how each place it was in had it (put back there, it is that again, to the letter).
// pair: a user name and password from the address.
export interface HiddenKey { plain: string; raw: Partial<Record<Place, string>>; pair?: boolean }
export type HiddenKeys = Map<string, HiddenKey>;

export const KEY_AGAIN = 'YOUR_API_KEY';
// A stand-in as the model may write it: as a {{reference}} (left in its braces, the key would read as one, and be
// shown the next time), in its brackets, with them encoded for an address, or without.
const STAND_IN = new RegExp(['\\{\\{\\s*\\[?(KEY_\\d+)\\]?\\s*\\}\\}', '\\[([Kk][Ee][Yy]_\\d+)\\]',
  '%5[Bb](KEY_\\d+)%5[Dd]', '(?<![A-Za-z0-9_])(KEY_\\d+)(?![A-Za-z0-9_])'].join('|'), 'g');
// Braces around one with other text ({{v [KEY_1]}}): no reference either, and in them the key would be taken apart.
const IN_BRACES = /\{\{([^{}]*\[KEY_\d+\][^{}]*)\}\}/gi;
const known = (keys: HiddenKeys, names: Array<string | undefined>) =>
  keys.get(`[${names.find(n => n !== undefined)?.toUpperCase()}]`);
// Everything between the scheme (which may be missing) and the last @ before the host's end; a {{name}} whole, as it
// can hold a "?". (?!\s): or a long run of spaces is split every way there is, which takes minutes.
const SIGN_IN = /^(\s*(?:[a-z][a-z0-9+.-]*:\/\/)?)(?!\s)((?:\{\{[^{}]*\}\}|(?!\{\{[^{}]*\}\})[^/?#])*)@/i;
const HOST_END = /^\s*(?:[a-z][a-z0-9+.-]*:\/\/)?[^/\\]*/i;
const AFTER_HOST = /^((?:\{\{[^{}]*\}\}|(?!\{\{[^{}]*\}\})[^?#])*)(\?[^#]*)?(#[\s\S]*)?$/;
const isJson = (text: string) => /^\s*(?:\{(?!\{)|\[(?!KEY_\d+\]))/.test(text);
const bodyPlace = (text: string): Place => (isJson(text) ? 'json' : /^[^\s<]+=/.test(text) ? 'form' : 'text');

// change applied to what is around the {{references}} in text, which stay as they are.
const aroundRefs = (text: string, change: (part: string) => string) =>
  text.split(/(\{\{[^{}]+\}\})/).map((part, i) => (i % 2 ? part : change(part))).join('');
const attempt = (text: string, change: (t: string) => string): string => {
  try { return change(text); } catch { return text; }
};
const encoded = (text: string) => aroundRefs(text, part => attempt(part, encodeURIComponent));
const plainOf = (raw: string, place: Place): string => {
  if (place === 'text') return raw;
  if (place === 'json') return attempt(raw, t => JSON.parse(`"${t}"`) as string);
  return aroundRefs(raw, part => attempt(part, decodeURIComponent));
};
const written = (plain: string, place: Place): string => {
  if (place === 'text') return plain;
  if (place === 'json') return JSON.stringify(plain).slice(1, -1);
  if (place !== 'signIn') return encoded(plain);
  const colon = plain.indexOf(':');
  return colon < 0 ? encoded(plain) : `${encoded(plain.slice(0, colon))}:${encoded(plain.slice(colon + 1))}`;
};

// text by the parts of an address, each changed in its own way.
function byAddressPart(text: string, change: {
  signIn: (t: string) => string; path: (t: string) => string; query: (t: string) => string; hash: (t: string) => string;
}): string {
  const signIn = SIGN_IN.exec(text);
  const rest = signIn ? text.slice(signIn[0].length) : text;
  const [, path, query, fragment] = AFTER_HOST.exec(rest) ?? ['', rest];
  return (signIn ? `${signIn[1]}${change.signIn(signIn[2])}@` : '') + change.path(path)
    + (query ? `?${change.query(query.slice(1))}` : '') + (fragment ? `#${change.hash(fragment.slice(1))}` : '');
}

// An address without its website's name, which stays readable whatever is in it: a fix can't change it and keep a key.
export const withoutHost = (text: string): string => byAddressPart(text,
  { signIn: t => t, path: t => t.replace(HOST_END, ''), query: t => t, hash: t => t });

const isPair = (p: unknown): p is Pair =>
  !!p && typeof (p as Pair).key === 'string' && typeof (p as Pair).value === 'string';

// The request with its keys hidden, and nothing else of the form: only what the model may change, in the shape the
// dialog sends it. known: what the form's earlier requests say is a key (http-config-key-memory.ts).
export function hideKeys(
  config: HelperConfig, isRef: IsRef, known?: KnownKeys,
): { config: HelperConfig; keys: HiddenKeys } {
  const reads: Reads = { isRef, heldKey: known?.holds };
  const keys: HiddenKeys = new Map();
  // The person's own text may hold a [KEY_1] too: that number isn't used.
  const taken = new Set([...JSON.stringify(config).matchAll(/KEY_(\d+)/gi)].map(m => Number(m[1])));
  const byPlain = new Map<string, string[]>();
  let n = 0;
  const standIn = (raw: string, place: Place, pair = false): string => {
    // A key left in braces is what is in them, anywhere but where it was.
    const plain = known?.same(raw) ?? plainOf(raw, place).replace(/^\{\{([^{}]*)\}\}$/, '$1');
    const same = byPlain.get(plain) ?? [];
    for (const name of same) {
      const k = keys.get(name)!;
      if ((k.raw[place] ?? raw) === raw) { k.raw[place] = raw; return name; }
    }
    do n++; while (taken.has(n));
    const name = `[KEY_${n}]`;
    keys.set(name, { plain, raw: { [place]: raw }, ...(pair ? { pair } : {}) });
    byPlain.set(plain, [...same, name]);
    return name;
  };
  // from: where an earlier key is looked for (not in an address's host, which a fix can't change and keep the key).
  const hide = (text: string, spots: Span[], place: Place, from = 0): string => {
    let out = '', at = 0;
    const again = (known?.spots(text.slice(from)) ?? []).map(([a, b]): Span => [a + from, b + from]);
    // What a name or format says is a key: not when it is only columns, or what is left of it is a sample or "Bearer".
    const named = outsideRefs(text, joinSpans(spots), isRef).filter(([a, b]) => !isOnlyRefs(text.slice(a, b), isRef));
    for (const [a, b] of joinSpans([...named, ...outsideRefs(text, joinSpans(again), isRef)])) {
      out += text.slice(at, a) + standIn(text.slice(a, b), place);
      at = b;
    }
    return out + text.slice(at);
  };
  const address = (text: string): string => {
    // Kept as a path's text, so the fix writes it as a sign-in: encoded, which is the repair it needs.
    const meant = meantSignIn(text);
    if (meant) {
      return `${text.slice(0, meant.start)}${standIn(text.slice(meant.start, meant.end), 'typed', true)}@${
        address(text.slice(meant.end + 1))}`;
    }
    return byAddressPart(text, {
      signIn: t => (t.split(':').every(p => isNoKey(p, isRef)) ? t : standIn(t, 'signIn', true)),
      path: t => hide(t, textSpots(t, reads), 'path', HOST_END.exec(t)![0].length),
      query: t => hide(t, pairSpots(t, reads), 'query'), hash: t => hide(t, pairSpots(t, reads), 'hash'),
    });
  };
  const body = (text: string) => {
    const place = bodyPlace(text);
    return hide(text, place === 'json' ? jsonSpots(text, reads) : place === 'form' ? pairSpots(text, reads)
      : textSpots(text, reads), place);
  };
  const { method, endpointUrl, headers, queryParams, body: text, responseMapping } = config;
  return { keys, config: {
    ...(typeof method === 'string' ? { method } : {}),
    ...(typeof endpointUrl === 'string' ? { endpointUrl: address(endpointUrl) } : {}),
    ...(Array.isArray(headers) ? { headers: headers.filter(isPair).map(({ key, value }) => ({
      key: hide(key, headerNameSpots(key, reads), 'text'), value: hide(value, headerSpots(key, value, reads), 'text'),
    })) } : {}),
    ...(Array.isArray(queryParams) ? { queryParams: queryParams.filter(isPair).map(({ key, value }) => ({
      key: hide(key, textSpots(key, reads), 'row'), value: hide(value, fieldSpots(key, value, reads), 'row'),
    })) } : {}),
    ...(typeof text === 'string' ? { body: body(text) } : {}),
    ...(Array.isArray(responseMapping) ? { responseMapping } : {}),
  } };
}

const needsBasic = (k?: HiddenKey) => !!k?.pair && k.raw.text === undefined && /^[^:]+:[\s\S]/.test(k.plain);

// The answer with each stand-in as the key it stands for, written for where it is now, or as YOUR_API_KEY when the
// keys may not go there (left: one was).
export function putKeysBack<T extends HelperConfig>(
  answer: T, keys: HiddenKeys, may: boolean,
): { config: T; left: boolean } {
  let left = false;
  const again = () => { left = true; return KEY_AGAIN; };
  const back = (from: string, place: Place) => {
    const text = from.replace(IN_BRACES, (whole, inside: string) =>
      (/^\s*\[KEY_\d+\]\s*$/i.test(inside) ? whole : inside));
    return text.replace(STAND_IN, (whole, a, b, c, d, at: number) => {
      const k = known(keys, [a, b, c, d]);
      if (!k) return whole;
      if (!may) return again();
      if (k.raw[place] !== undefined) return k.raw[place];
      if (!k.pair || place !== 'text') return written(k.plain, place);
      // A user name and password from the address, now in a header: "Basic" takes them in base64, which can't be made
      // before a row fills in a {{name}}. Elsewhere an empty half is left out ("key:" is the key).
      if (!/basic\s+$/i.test(text.slice(0, at))) return k.plain.replace(/^:|:$/g, '');
      if (k.plain.includes('{{')) return again();
      return Buffer.from(k.plain.includes(':') ? k.plain : `${k.plain}:`, 'utf8').toString('base64');
    });
  };
  // That user name and password alone in an Authorization header: "Basic" was left out, and without it no API reads
  // it. Not a key alone before the @, which some APIs take as it is, nor one that a header had already.
  const scheme = ({ key, value }: Pair) => {
    const alone = value.trim()
      .replace(STAND_IN, (whole, a, b, c, d) => (needsBasic(known(keys, [a, b, c, d])) ? '' : whole));
    return /^\s*(?:proxy-)?authorization\s*$/i.test(key) && value.trim() && !alone ? `Basic ${value.trim()}` : value;
  };
  const pairs = (list: Pair[], place: Place) => list.map(p => ({
    ...p, key: back(p.key, place), value: back(place === 'text' ? scheme(p) : p.value, place) }));
  const config = {
    ...answer,
    ...(answer.endpointUrl !== undefined ? { endpointUrl: byAddressPart(answer.endpointUrl, {
      signIn: t => back(t, 'signIn'), path: t => back(t, 'path'), query: t => back(t, 'query'),
      hash: t => back(t, 'hash') }) } : {}),
    ...(answer.headers ? { headers: pairs(answer.headers, 'text') } : {}),
    ...(answer.queryParams ? { queryParams: pairs(answer.queryParams, 'row') } : {}),
    ...(answer.body ? { body: back(answer.body, bodyPlace(answer.body)) } : {}),
    // Column names: a stand-in there is only a slip of the model's.
    ...(answer.connectionName ? { connectionName: withoutStandIns(answer.connectionName, keys) } : {}),
    ...(answer.responseMapping ? { responseMapping: answer.responseMapping
      .map(m => ({ ...m, columnName: withoutStandIns(m.columnName, keys) })) } : {}),
  };
  return { config, left };
}

// The model's sentence for the person: never a stand-in's name.
export const withoutStandIns = (text: string, keys: HiddenKeys): string =>
  text.replace(STAND_IN, (whole, a, b, c, d) => (known(keys, [a, b, c, d]) ? 'your key' : whole));
