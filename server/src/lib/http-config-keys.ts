// The real keys in an HTTP API column's setup, hidden before an AI helper sees it and put back in what it answers
// (routes/http-ai-troubleshoot.ts). Pure. Each key becomes [KEY_1], [KEY_2]…, the same one wherever it is, so the
// model can move it (another header is a common fix) without ever reading it. What counts as a key is what a pasted
// cURL command's is (lib/curl/key-detect.ts), plus a user and password in the address and any "Bearer x" header. A
// reference ({{name}}, or a /name of a column or saved key) is no secret and stays as it is.
//
// The errors the model reads were written by the API that was called, so they can ask it for anything: a key goes
// back only while the request still goes to the same site (keysFit), else the person puts it in again.
import { parse } from 'tldts';
import { findKeys, type Draft } from './curl/key-detect';
import { isPlaceholder } from './curl/key-rules';

export interface HelperConfig {
  endpointUrl?: string; body?: string;
  headers?: Array<{ key: string; value: string }>; queryParams?: Array<{ key: string; value: string }>;
  [field: string]: unknown;
}
// The hidden keys by their stand-in. inJson: as written inside a JSON string (its escapes included).
export type HiddenKeys = Map<string, { key: string; inJson: boolean }>;
type Span = [start: number, end: number];

export const KEY_AGAIN = 'YOUR_API_KEY';
const STAND_IN = /\[KEY_\d+\]/g;
const AUTH_SCHEME = /^(?:bearer|basic)\s+(?=\S)/i;
const SLASH_REF = /^\/([a-zA-Z0-9_-]+)$/;
const ONLY_REF = /^\{\{[^{}]+\}\}$/;
const USERINFO = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#@]+)@/i;
// Shorter than this, a key's text is too common to look for in an error message.
const MIN_ECHO = 6;
const isJson = (text: string) => /^\s*[[{]/.test(text);

// Where the keys are in one field, or its whole text when a key and a reference can't be told apart (findKeys throws).
function keySpans(draft: Partial<Draft>, text: string, isRef: (name: string) => boolean): Span[] {
  const isSlashRef = (key: string) => isRef(SLASH_REF.exec(key.trim())?.[1] ?? '');
  try {
    return findKeys({ method: 'GET', base: '', query: [], headers: [], ...draft },
      { resolves: () => true, variables: [] })
      .filter(f => f.kind === 'value' && !isSlashRef(text.slice(f.start, f.end)))
      .map(f => [f.start, f.end]);
  } catch { return [[0, text.length]]; }
}

export function hideKeys(
  config: HelperConfig, isRef: (name: string) => boolean,
): { config: HelperConfig; keys: HiddenKeys } {
  const keys: HiddenKeys = new Map();
  const taken = JSON.stringify(config);
  let n = 0;
  const standIn = (key: string, inJson: boolean): string => {
    for (const [name, k] of keys) if (k.key === key) return name;
    do n++; while (taken.includes(`[KEY_${n}]`));
    keys.set(`[KEY_${n}]`, { key, inJson });
    return `[KEY_${n}]`;
  };
  const hide = (text: string, spans: Span[], inJson = false): string => {
    let out = text;
    for (const [a, b] of [...spans].sort((x, y) => y[0] - x[0])) {
      if (text.slice(a, b).trim()) out = out.slice(0, a) + standIn(text.slice(a, b), inJson) + out.slice(b);
    }
    return out;
  };
  const param = (key: string, value: string) =>
    hide(value, keySpans({ query: [{ key, value, bare: false }] }, value, isRef));
  const header = (name: string, value: string) => {
    const scheme = AUTH_SCHEME.exec(value)?.[0].length;
    if (scheme === undefined) return hide(value, keySpans({ headers: [{ name, value }] }, value, isRef));
    // "Bearer x" is a key in any header, whatever the header is called.
    const rest = value.slice(scheme).trim();
    const noKey = ONLY_REF.test(rest) || isPlaceholder(rest) || isRef(SLASH_REF.exec(rest)?.[1] ?? '');
    return noKey ? value : hide(value, [[scheme, value.length]]);
  };
  const url = (text: string) => {
    const signIn = text.replace(USERINFO, (whole, scheme: string, info: string) =>
      (info.split(':').every(p => ONLY_REF.test(p)) ? whole : `${scheme}${standIn(info, false)}@`));
    const [address, ...query] = signIn.split('?');
    const base = hide(address, keySpans({ base: address }, address, isRef));
    return !query.length ? base : `${base}?${query.join('?').split('&').map(pair => {
      const eq = pair.indexOf('=');
      return eq < 0 ? hide(pair, keySpans({ base: pair }, pair, isRef))
        : `${pair.slice(0, eq)}=${param(pair.slice(0, eq), pair.slice(eq + 1))}`;
    }).join('&')}`;
  };
  const pairs = (list: NonNullable<HelperConfig['headers']>, one: (key: string, value: string) => string) =>
    list.map(p => (typeof p?.key === 'string' && typeof p.value === 'string'
      ? { ...p, value: one(p.key, p.value) } : p));
  return {
    config: {
      ...config,
      ...(typeof config.endpointUrl === 'string' ? { endpointUrl: url(config.endpointUrl) } : {}),
      ...(Array.isArray(config.headers) ? { headers: pairs(config.headers, header) } : {}),
      ...(Array.isArray(config.queryParams) ? { queryParams: pairs(config.queryParams, param) } : {}),
      ...(typeof config.body === 'string'
        ? { body: hide(config.body, keySpans({ body: config.body }, config.body, isRef), isJson(config.body)) } : {}),
    },
    keys,
  };
}

// A hidden key an API repeated in its error message ("Invalid key abc…") becomes its stand-in there too.
export function hideEchoes(text: string, keys: HiddenKeys): string {
  let out = text;
  for (const [name, { key }] of [...keys].sort((a, b) => b[1].key.length - a[1].key.length)) {
    if (key.trim().length >= MIN_ECHO) out = out.split(key.trim()).join(name);
  }
  return out;
}

// The address as the request parses it (a bare host is https, as the dialog sends it), or null.
const addressOf = (url: string): URL | null => {
  const text = url.trim();
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`); } catch { return null; }
};
export const siteOf = (url: string): string => addressOf(url)?.host ?? '';

// Whether the keys of a request to `before` may go to `after`: the same host, or another of the same site over no
// less safe a connection (api.acme.com and www.acme.com; not two apps on one hosting company's domain).
export function keysFit(before: string, after: string): boolean {
  const [a, b] = [addressOf(before), addressOf(after)];
  if (!a?.host || !b?.host || (a.protocol === 'https:' && b.protocol !== 'https:')) return false;
  if (a.host === b.host) return true;
  // A host with a {{column}} in it is a site of its own for each row.
  const site = (u: URL) => (/[{}]|%7B/i.test(u.host) ? null : parse(u.hostname, { allowPrivateDomains: true }).domain);
  return site(a) !== null && site(a) === site(b);
}

// The answer with each stand-in as the key it stands for, or as YOUR_API_KEY when the keys may not go there.
export function putKeysBack<T extends HelperConfig>(answer: T, keys: HiddenKeys, fit: boolean): T {
  const back = (text: string, json = false) => text.replace(STAND_IN, name => {
    const k = keys.get(name);
    if (!k) return name;
    if (!fit) return KEY_AGAIN;
    if (json === k.inJson) return k.key;
    if (json) return JSON.stringify(k.key).slice(1, -1);
    try { return JSON.parse(`"${k.key}"`) as string; } catch { return k.key; }
  });
  const pairs = (list: HelperConfig['headers']) => list?.map(p => ({ ...p, value: back(p.value) }));
  return {
    ...answer,
    ...(answer.endpointUrl !== undefined ? { endpointUrl: back(answer.endpointUrl) } : {}),
    ...(answer.headers ? { headers: pairs(answer.headers) } : {}),
    ...(answer.queryParams ? { queryParams: pairs(answer.queryParams) } : {}),
    ...(answer.body ? { body: back(answer.body, isJson(answer.body)) } : {}),
  };
}

// The model's sentence for the person: never a stand-in's name.
export const withoutStandIns = (text: string): string => text.replace(STAND_IN, 'your key');
export const holdsStandIn = (answer: HelperConfig): boolean => JSON.stringify(answer).search(STAND_IN) >= 0;
