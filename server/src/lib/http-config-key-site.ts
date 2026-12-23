// Where a request's keys may go once an AI helper changed it (http-config-keys.ts), and what the person is told before
// they apply it. The errors the model reads were written by the API that was called, so they can ask it for anything:
// to call another website with the same key, or to add another saved key. A pasted key goes back only into a request
// to the same website; a saved key's {{name}} stays, and the person hears which key goes where.
//
// It is not a hunt for tricks. A key goes back only when the website part of the address is the very same, so that
// every row calls what it called before (whereKeysGo): one fix can't move it, so no number of them in a row can.
// Everything else is another website, a harmless change too (www to api, another port), and the person puts the key in
// again. What is read is what is sent: the address with the query rows joined on, since a "{{" left open in one can
// close in the other, and references by the request builder's own pattern, since a /name after a dot or a hidden
// character is filled in without its slash.
import { TEMPLATE_TOKEN_RE, extractTemplateTokenNames } from './template-tokens';
import type { HelperConfig } from './http-config-keys';

// same: the keys may go. insecure: the same website, but http where it was https. elsewhere: another website, or an
// address that doesn't say for sure that it isn't.
export type KeysGo = 'same' | 'insecure' | 'elsewhere';

const pairsOf = (list: HelperConfig['headers']) => (Array.isArray(list) ? list : [])
  .filter(p => typeof p?.key === 'string' && typeof p.value === 'string');

// The address as the dialog sends it (client toServerConfig.ts and requestUrl.ts withQuery): the query rows joined on.
export function joinedAddress({ endpointUrl, queryParams }: HelperConfig): string {
  const url = typeof endpointUrl === 'string' ? endpointUrl : '';
  const query = pairsOf(queryParams).filter(p => p.key.trim()).map(p => `${p.key.trim()}=${p.value}`).join('&');
  return !query ? url : `${url}${url.replace(/\{\{[^{}]+\}\}/g, '').includes('?') ? '&' : '?'}${query}`;
}

const HTTP = /^https?:$/;
const readUrl = (text: string): URL | null => {
  for (const url of [text, `https://${text}`]) {
    try { const u = new URL(url); if (HTTP.test(u.protocol) && u.host) return u; } catch { /* the next */ }
    if (/^\s*[a-z][a-z0-9+.-]*:\/\//i.test(text)) return null; // it has a scheme of its own
  }
  return null;
};

// An address up to its query. url: when nothing up to the host's end is filled in, what the URL parser makes of it.
// host: when a {{name}} is, that part as typed, and rest, the path. Neither: it doesn't say where it goes.
// A /name can't follow: the "/" after it begins the path (lib/template-tokens.ts).
const CLOSED = /[A-Za-z0-9_:}]$/;
interface Address { url: URL | null; scheme: string; host: string; rest: string }
const HOST = /^(?:(https?):\/\/((?:\{\{[^{}]+\}\}|[^\s{}/?#\\])+)|((?:\{\{[^{}]+\}\})+))(?=[/?#]|$)/i;
function read(joined: string): Address {
  const text = /^[^?#]*/.exec(joined)![0];
  if (!/[{}]/.test(text) && text.search(TEMPLATE_TOKEN_RE) < 0) {
    const url = readUrl(text);
    return { url, scheme: url?.protocol.slice(0, -1) ?? '', host: '', rest: '' };
  }
  const m = HOST.exec(joined); // a {{name}} can hold a "?" itself
  // As the builder reads it: {{ name }} is {{name}}.
  const host = (m?.[2] ?? m?.[3] ?? '').replace(/\{\{([^{}]*)\}\}/g, (_, name: string) => `{{${name.trim()}}}`);
  const scheme = m?.[1]?.toLowerCase() ?? '';
  const url = !host.includes('{') && CLOSED.test(host) ? readUrl(`${scheme}://${host}`) : null;
  return { url, scheme, host, rest: joined.slice(m?.[0].length ?? 0) };
}

// Whether a host is its text and the row's cells whatever the path is. Not when it is only {{names}}: with empty cells
// the first part of the path is the host. Nor when it ends in a character a /name can follow ("рф", "."): that part can
// be filled in and glued to it.
const literalOf = (host: string) => host.replace(/\{\{[^{}]+\}\}/g, '');
const isWhole = (host: string) => /[A-Za-z0-9]/.test(literalOf(host)) && CLOSED.test(host);
const firstPart = (rest: string) => /^\/+[^/?#\\]*/.exec(rest)?.[0] ?? '';

// The headers that decide who answers, and whose certificate the call accepts: a Host header, or one whose name holds a
// reference, which can be "Host" for a row. Of two of one name the last is sent. None when they only say the address's
// own host; next to another one that row counts too, since it can be what overrides it.
type Header = [name: string, value: string];
const isOwnHost = ([name, value]: Header, url: URL | null) =>
  name.toLowerCase() === 'host' && value.toLowerCase() === url?.host;
const decidingHeaders = (c: HelperConfig, url: URL | null): Header[] => {
  const all = [...new Map(pairsOf(c.headers).map(h => [h.key.trim(), h.value.replace(/^[ \t]+|[ \t]+$/g, '')]))]
    .filter(([name]) => name.toLowerCase() === 'host' || /[{}]/.test(name) || name.search(TEMPLATE_TOKEN_RE) >= 0);
  return all.every(header => isOwnHost(header, url)) ? [] : all;
};

export function whereKeysGo(before: HelperConfig, after: HelperConfig): KeysGo {
  const [from, to] = [joinedAddress(before), joinedAddress(after)];
  const [a, b] = [read(from), read(to)];
  // As JSON: joined by a ":", which a name can hold itself, two headers could read as one.
  const [had, has] = [decidingHeaders(before, a.url), decidingHeaders(after, b.url)].map(h => JSON.stringify(h));
  if (had !== has) return 'elsewhere';
  if (from === to) return 'same';
  // Read, never guessed: before may be the last fix, which the same error steered.
  if (b.url ? a.url?.host !== b.url.host : !isWhole(b.host) || a.host !== b.host) return 'elsewhere';
  return a.scheme === 'https' && b.scheme !== 'https' ? 'insecure' : 'same';
}

// The first of those headers that the fix added or changed.
function otherHost(before: HelperConfig, after: HelperConfig, url: URL | null): string | undefined {
  const had = decidingHeaders(before, null).map(h => JSON.stringify(h));
  const found = decidingHeaders(after, url).find(h => !had.includes(JSON.stringify(h)) && !isOwnHost(h, url));
  if (!found) return undefined;
  const [name, value] = found;
  return name.toLowerCase() === 'host' ? `the Host header ${value}` : `the header ${name}: ${value}`;
}

// The website as the browser would name it (a look-alike letter shows as xn--…), a very long one by its end, which
// says whose it is. When a reference can decide it, the text as typed, with it; null when that is too long to read,
// isn't plain letters, or the address doesn't say. A header that decides too is said next to it.
function siteOf(before: HelperConfig, answer: HelperConfig): string | null {
  const { url, host, rest } = read(joinedAddress(answer));
  const at = host.lastIndexOf('@') + 1;
  // The path's first part is told where it can be the host, or be glued to it: whole, or not at all.
  const part = isWhole(host) ? '' : firstPart(rest);
  const typed = (host.slice(0, at).includes('{') ? host : host.slice(at)) + part;
  const readable = host !== '' && typed.length <= 100 && /^[\x20-\x7E]*$/.test(literalOf(typed))
    && (part === '' ? CLOSED.test(host) || !rest : /^\/+[\w.@-]*\w$/.test(part) && rest[part.length] !== '\\');
  const long = (text: string) => (text.length > 100 ? `…${text.slice(-100)}` : text);
  const site = url ? long(url.host) : readable ? typed : null;
  const other = otherHost(before, answer, url);
  return other === undefined ? site : `${site ?? 'the address below'}, with ${long(other)}`;
}

// Where a request goes, for the note on the saved keys AI Generate put in it; null: its address doesn't say.
export function websiteOf(c: HelperConfig): string | null {
  const site = siteOf({}, c);
  return site && read(joinedAddress(c)).scheme === 'http' ? `${site} over http, which isn't secure` : site;
}

// The column and key names a request reads, each of its texts by itself as the request builder does: in one JSON text
// a tab in {{<tab>name}} would be "\t", and the name another.
export const namesIn = (c: HelperConfig): string[] => [...new Set(
  [c.endpointUrl, c.body, ...[...pairsOf(c.headers), ...pairsOf(c.queryParams)].flatMap(p => [p?.key, p?.value])]
    .flatMap(text => (typeof text === 'string' ? extractTemplateTokenNames(text) : [])))];

// What the person is told with the fix, or ''. answer still holds the stand-ins; left: a pasted key was left out.
// Another website is always said: it may get a key that wasn't recognized as one.
export function keyNote(
  before: HelperConfig, answer: HelperConfig, go: KeysGo, left: boolean, isSaved: (name: string) => boolean,
): string {
  const had = namesIn(before);
  const names = namesIn(answer).filter(name => isSaved(name) && (go !== 'same' || !had.includes(name)));
  const last = names[names.length - 1];
  const listed = names.length > 1 ? `keys ${names.slice(0, -1).join(', ')} and ${last}` : `key ${last}`;
  // What may well be the same website isn't called a different one: the same text, which a row's cells can still make
  // another, or the address's own host, where a {{name}} before its @ or a Host header had a say.
  const [a, b] = [read(joinedAddress(before)), read(joinedAddress(answer))];
  const added = otherHost(before, answer, b.url) !== undefined;
  const site = !added && !b.url && b.host !== '' && a.host === b.host ? null : siteOf(before, answer);
  const maybe = !added && !!b.url && (a.url?.host === b.url.host || a.host.toLowerCase().endsWith(`@${b.url.host}`));
  const says: string[] = [];
  if (go === 'elsewhere') {
    says.push(!site ? 'Cubex can\'t tell which website this calls.'
      : maybe ? `This calls ${site}. Cubex can't tell if that's the same website as before.`
        : `This calls a different website (${site}).`);
  }
  if (go === 'insecure') says.push(`This calls ${site ?? 'its website'} over http, which isn't secure.`);
  if (left) says.push(`Your key was left out: put it in again${go === 'same' ? '.' : ' if you trust it.'}`);
  if (names.length > 0) {
    const where = site ?? 'a website Cubex can\'t tell';
    says.push(go === 'same' ? `This adds your saved ${listed}, which would go to ${where}.`
      : `Your saved ${listed} would go there.`, 'Apply it only if you trust that.');
  }
  return says.map(s => ` ${s}`).join('');
}
