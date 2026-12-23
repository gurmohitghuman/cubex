// Where a request's keys may go once an AI helper changed it (http-config-keys.ts), and what the person is told before
// they apply it. The errors the model reads were written by the API that was called, so they can ask it for anything:
// to call another website with the same key, or to add another saved key. A pasted key goes back only into a request
// to the same website; a saved key's {{name}} stays, and the person hears which key goes where. Everything is read as
// the request is really sent: each text by itself, the address as the URL parser reads it.
import { parse } from 'tldts';
import { meantSignIn } from './http-config-key-spots';
import { TEMPLATE_TOKEN_RE, extractTemplateTokenNames } from './template-tokens';
import type { HelperConfig } from './http-config-keys';

// same: the keys may go. insecure: the same website, but http where it was https. elsewhere: another website.
export type KeysGo = 'same' | 'insecure' | 'elsewhere';

// The parser drops tabs and line breaks anywhere and anything unprintable before the address, and takes any slashes
// after "https:", none and "\" included.
const asParsed = (text: string) => text.replace(/[\t\n\r]/g, '').replace(/^[\x00-\x20]+/, '');
// References are found first, by the request builder's own pattern: a {{name}} can hold a "?", and a /name after a
// dot or a hidden character is filled in without its slash ("https://acme.com./Domain@evil.com" calls evil.com). Each
// is one MARK in what is read here. No scheme reads as https; any other than http and https is never sent, and has
// no host here.
const MARK = '\uE000';
const START = new RegExp('^(?:(https?):[\\\\/]*|[a-z][a-z0-9+.-]*:\\/\\/[\\s\\S]*)?([^/?#\\\\]*)', 'i');
// marked: the host with its references as marks; host: as typed. whole: the address up to its query, as typed.
interface Start { scheme: string; marked: string; host: string; whole: string }
function startOf(url: string): Start {
  const refs: string[] = [];
  const text = asParsed(url.replace(/\uE000/g, '\uFFFD')
    .replace(TEMPLATE_TOKEN_RE, ref => { refs.push(ref); return MARK; }));
  const [, scheme = 'https', marked = ''] = START.exec(text) ?? [];
  const typed = (part: string) => { let n = 0; return part.replace(/\uE000/g, () => refs[n++]).trim(); };
  return { scheme: scheme.toLowerCase(), marked, host: typed(marked), whole: typed(/^[^?#]*/.exec(text)![0]) };
}
const parsed = (start: { scheme: string; host: string }): URL | null => {
  try { return new URL(`${start.scheme}://${start.host}`); } catch { return null; }
};
// A host that is only references, or references before the "https:" itself: for a row whose cells are empty, what
// follows is the host ("https://{{Host}}/evil.com").
const openEnded = ({ marked }: Start) => marked.includes(MARK)
  && !/[a-z0-9]/i.test(marked.replace(/\uE000/g, '').replace(/^\s*https?:?/i, ''));

// The names every company gives its own hosts. Any other may be another customer's: one.zendesk.com and
// two.zendesk.com are two companies.
const OWN_HOST = /^(?:www|apis?|v)\d*$/;
const onSameSite = (a: URL, b: URL): boolean => {
  const [x, y] = [a, b].map(u => parse(u.hostname, { allowPrivateDomains: true }));
  return !!x.domain && x.domain === y.domain
    && [x, y].every(p => (p.subdomain ?? '').split('.').every(label => !label || OWN_HOST.test(label)));
};

const pairsOf = (list: HelperConfig['headers']) => (Array.isArray(list) ? list : []);
// As they are sent: of two headers of one name, the last (client toServerConfig.ts).
const hostHeaders = (c: HelperConfig) => [...new Map(pairsOf(c.headers)
  .filter(h => typeof h?.key === 'string' && typeof h.value === 'string').map(h => [h.key.trim(), h.value]))]
  .filter(([name]) => name.toLowerCase() === 'host').map(([, value]) => value.trim().toLowerCase());
// A Host header the fix added or changed, if it isn't the address's own host: it decides who answers, and whose
// certificate the call accepts.
function otherHost(before: HelperConfig, after: HelperConfig): string | undefined {
  const own = [...hostHeaders(before), parsed(startOf(after.endpointUrl ?? ''))?.host];
  return hostHeaders(after).find(host => !own.includes(host));
}

export function whereKeysGo(before: HelperConfig, after: HelperConfig): KeysGo {
  if (otherHost(before, after) !== undefined) return 'elsewhere';
  const from = typeof before.endpointUrl === 'string' ? before.endpointUrl : '';
  const [a, b] = [startOf(from), startOf(after.endpointUrl ?? '')];
  let same = a.host !== '' && a.host === b.host && (!openEnded(b) || a.whole === b.whole);
  if (!same) {
    // A {{column}} up to the host's end can hold any address, each row its own: {{Path}} in evil.com{{Path}}@acme.com
    // ends the host at evil.com. Only the very same text is the same website. (In the person's own address, what is
    // before the @ is their user name and password.)
    const meant = meantSignIn(from);
    const own = meant ? startOf(from.slice(meant.end + 1)) : a;
    const after = (host: string) => host.slice(host.lastIndexOf('@') + 1);
    if (after(own.marked).includes(MARK) || b.marked.includes(MARK)) return 'elsewhere';
    const [x, y] = [parsed({ ...a, host: after(own.host) }), parsed(b)];
    same = !!x?.host && !!y?.host && (x.host === y.host || onSameSite(x, y));
  }
  if (!same) return 'elsewhere';
  return a.scheme === 'https' && b.scheme !== 'https' ? 'insecure' : 'same';
}

// The website as the browser would name it (a look-alike letter shows as xn--…), a very long one by its end, which
// says whose it is. With a reference in it, the text as it is: before the @ too, since what comes last isn't what is
// called, and the path too when that can be the host. A Host header of another name is said next to it: over http the
// address gets the request, over https the header's name has to be the server's.
function siteOf(before: HelperConfig, answer: HelperConfig): string {
  const start = startOf(answer.endpointUrl ?? '');
  const at = start.host.lastIndexOf('@') + 1;
  const site = !start.marked.includes(MARK) ? parsed(start)?.host : openEnded(start) ? start.whole
    : start.host.slice(start.marked.slice(0, start.marked.lastIndexOf('@') + 1).includes(MARK) ? 0 : at);
  const short = (host: string) => (host.length > 100 ? `…${host.slice(-100)}` : host);
  const other = otherHost(before, answer);
  return (site ? short(site) : 'unknown') + (other === undefined ? '' : `, with the Host header ${short(other)}`);
}

// Where a request goes, for the note on the saved keys AI Generate put in it.
export const websiteOf = (c: HelperConfig): string => siteOf({}, c)
  + (startOf(c.endpointUrl ?? '').scheme === 'http' ? ' over http, which isn\'t secure' : '');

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
  if (go === 'elsewhere') says.push(`This calls a different website (${site}).`);
  if (go === 'insecure') says.push(`This calls ${site} over http, which isn't secure.`);
  if (left) says.push(`Your key was left out: put it in again${go === 'same' ? '.' : ' if you trust it.'}`);
  if (names.length > 0) {
    says.push(go === 'same' ? `This adds your saved ${listed}, which would go to ${site}.`
      : `Your saved ${listed} would go there.`, 'Apply it only if you trust that.');
  }
  return says.map(s => ` ${s}`).join('');
}
