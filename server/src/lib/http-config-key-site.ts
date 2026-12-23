// Where a request's keys may go once an AI helper changed it (http-config-keys.ts), and what the person is told before
// they apply it. The errors the model reads were written by the API that was called, so they can ask it for anything:
// to call another website with the same key, or to add another saved key. A pasted key goes back only into a request
// to the same website; a saved key's {{name}} stays, and the person hears which key goes where.
//
// It is not a hunt for tricks: a key goes back only when the address is plain enough that no row can change where it
// goes (whereKeysGo names the cases), and everything else is another website. What is read is what is sent: the
// address with the query rows joined on, since a "{{" left open in one can close in the other, and references by the
// request builder's own pattern, since a /name after a dot or a hidden character is filled in without its slash.
import { parse } from 'tldts';
import { TEMPLATE_TOKEN_RE, extractTemplateTokenNames } from './template-tokens';
import type { HelperConfig } from './http-config-keys';

// same: the keys may go. insecure: the same website, but http where it was https. elsewhere: another website, or an
// address that doesn't say for sure.
export type KeysGo = 'same' | 'insecure' | 'elsewhere';

// The names every company gives its own hosts. Any other may be another customer's: one.zendesk.com and
// two.zendesk.com are two companies.
const OWN_HOST = /^(?:www|apis?|v)\d*$/;
const onSameSite = (a: URL, b: URL): boolean => {
  const [x, y] = [a, b].map(u => parse(u.hostname, { allowPrivateDomains: true }));
  // Another port of a named host is the same company's; of an IP address it may be anything.
  return !!x.domain && x.domain === y.domain && (a.hostname === b.hostname
    || [x, y].every(p => (p.subdomain ?? '').split('.').every(label => !label || OWN_HOST.test(label))));
};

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

// A host with {{names}} in it is the same one only as the very same text, and only while no path can become it:
//   - all references ("https://{{Domain}}/v1"): with an empty cell the first part of the path is the host, so that
//     part stays as it was, or is a word that is no website (no dot, no number: "v2") and that nothing can be glued to
//     (after a "-" a /name is filled in without its slash);
//   - ending in a character a /name can follow ("рф", "."): the first part of the path may be filled in, glued to the
//     host, so it stays as it was.
const literalOf = (host: string) => host.replace(/\{\{[^{}]+\}\}/g, '');
const isOpenEnded = (host: string) => !/[\p{L}\p{N}]/u.test(literalOf(host));
const firstPart = (rest: string) => /^\/+[^/?#\\]*/.exec(rest)?.[0] ?? '';
function sameText(a: Address, b: Address): boolean {
  if (!b.host || a.host !== b.host) return false;
  // "{{Site}}/v1" may get its "https://": a cell that has one of its own then calls nothing.
  if (a.scheme !== b.scheme && !(a.scheme ? b.scheme : b.scheme === 'https')) return false;
  const openEnded = isOpenEnded(b.host);
  const closed = CLOSED.test(b.host);
  const part = firstPart(b.rest);
  if ((closed && !openEnded) || !part) return true;
  return (/^\/+$/.test(part) && b.rest[part.length] !== '\\')
    || (part === firstPart(a.rest) && /^(?:\{\{[^{}]+\}\}|[^{}])*(?<=\w|\}\})$/.test(part))
    || (closed && /^\/+[A-Za-z](?:[\w-]*\w)?$/.test(part));
}

// The website the person's own request calls: read as any other, never guessed. It may be the last fix, which the same
// error steered, so what an odd address "meant" is what an attacker makes it mean. Only a {{name}} in the user name or
// password is looked past: the host after it is text a fix can't change without being another website.
function ownUrl(a: Address): URL | null {
  const at = a.host.lastIndexOf('@');
  return a.url ?? (at < 0 ? null : read(`${a.scheme}://${a.host.slice(at + 1)}`).url);
}

// A header the fix added or changed that decides who answers, and whose certificate the call accepts: a Host header
// that isn't the address's own host, or one whose name holds a reference, which can be "Host" for a row. Of two of
// one name the last is sent.
function otherHost(before: HelperConfig, after: HelperConfig, url: URL | null): string | undefined {
  const sent = (c: HelperConfig) => [...new Map(pairsOf(c.headers).map(h => [h.key.trim(), h.value.trim()]))];
  const had = new Set(sent(before).map(([name, value]) => `${name.toLowerCase()}:${value.toLowerCase()}`));
  const found = sent(after).find(([name, value]) => !had.has(`${name.toLowerCase()}:${value.toLowerCase()}`)
    && (name.toLowerCase() === 'host' ? value.toLowerCase() !== url?.host
      : /[{}]/.test(name) || name.search(TEMPLATE_TOKEN_RE) >= 0));
  if (!found) return undefined;
  return found[0].toLowerCase() === 'host' ? `the Host header ${found[1]}` : `the header ${found.join(': ')}`;
}

export function whereKeysGo(before: HelperConfig, after: HelperConfig): KeysGo {
  const [from, to] = [joinedAddress(before), joinedAddress(after)];
  const [a, b] = [read(from), read(to)];
  if (otherHost(before, after, b.url) !== undefined) return 'elsewhere';
  if (from === to) return 'same';
  const x = ownUrl(a);
  const same = b.url ? !!x && (x.host === b.url.host || onSameSite(x, b.url)) : sameText(a, b);
  if (!same) return 'elsewhere';
  return (b.url ? x!.protocol === 'https:' && b.url.protocol !== 'https:' : a.scheme === 'https' && b.scheme === 'http')
    ? 'insecure' : 'same';
}

// The website as the browser would name it (a look-alike letter shows as xn--…), a very long one by its end, which
// says whose it is. When a reference can decide it, the text as typed, with it; null when that is too long to read,
// isn't plain letters, or the address doesn't say. A header that decides too is said next to it.
function siteOf(before: HelperConfig, answer: HelperConfig): string | null {
  const { url, host, rest } = read(joinedAddress(answer));
  const at = host.lastIndexOf('@') + 1;
  // The path's first part is told where it can be the host, or be glued to it: whole, or not at all.
  const part = isOpenEnded(host) || !CLOSED.test(host) ? firstPart(rest) : '';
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
  const site = siteOf(before, answer);
  const says: string[] = [];
  if (go === 'elsewhere') {
    says.push(site ? `This calls a different website (${site}).` : 'Cubex can\'t tell which website this calls.');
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
